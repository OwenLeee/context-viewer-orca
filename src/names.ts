// The name Orca's chat list shows: the title given to the chat, else the start of the first message.
import { readRange, short, wordsOf } from './author.ts'
import { split, type Message } from './entries.ts'
import type { LogFile } from './log.ts'
import type { Label } from './types.ts'

const LONGEST = 48
/** Cut the way Orca does it: at most 48 characters, back to a space unless that loses half. */
export function shorten(text: string): string {
  const line = text.slice(0, 4000).replace(/\s+/g, ' ').trim()
  if (line.length <= LONGEST) return line
  let cut = line.slice(0, LONGEST)
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1)
  const space = cut.lastIndexOf(' ')
  return (space >= LONGEST / 2 ? cut.slice(0, space) : cut) + '…'
}

/** A bot's name, or the project and the workspace unless one says both. */
export function workspaceName(name: string, project: string | null | undefined): string {
  return !project || name.toLowerCase().startsWith(project.toLowerCase()) ? name : `${project}/${name}`
}
/** What goes in front of a chat's name; nothing when the name already starts with it. */
export function withPrefix(prefix: string, name: string): string {
  const next = name.slice(prefix.length, prefix.length + 1)
  const there = name.toLowerCase().startsWith(prefix.toLowerCase()) && !/[\p{L}\p{N}]/u.test(next)
  return prefix && !there ? `${prefix} - ` : ''
}

/** What a record that is not the person's says, and how well that tells sessions apart. */
function otherStart(r: Record<string, any>): { rank: number; label: Label } | null {
  if (r.isMeta || r.isSidechain || (r.type !== 'user' && r.type !== 'assistant')) return null
  const said = r.message?.content
  const content = (typeof said === 'string' ? [{ type: 'text', text: said }] : Array.isArray(said) ? said : []) as Message['content']
  const texts = content.filter((b) => b?.type === 'text')
  let best: { rank: number; label: Label } | null = null
  for (const e of split({ role: r.type, content: texts }, () => undefined)) {
    const rank = e.group === 'other' ? 1 : e.group === 'ai' ? 2 : 3
    if (!best || rank > best.rank) best = { rank, label: e.label }
  }
  return best
}

const CHUNK = 1 << 20
const TITLE = '"type":"custom-title"'
/** Where to stop looking for a first message. */
const FIRST_WITHIN = 1 << 24

/** Follows the name of one chat: reads what it must once, then only what is added. */
export class NameScan {
  private readonly file: LogFile
  private id = ''
  /** Titles are known up to here, the end of a whole line. */
  private offset = 0
  private title = ''
  /** The first message; looked for from `from` on until found. */
  private first = ''
  private other: { rank: number; label: Label } | null = null
  private start: Label | null = null
  private from = 0
  constructor(file: LogFile) {
    this.file = file
  }
  async read(): Promise<{ name: string; start: Label | null }> {
    const { size, id } = await this.file.stat()
    if (id !== this.id || size < this.offset) {
      this.id = id
      this.offset = this.from = 0
      this.title = this.first = ''
      this.start = this.other = null
    }
    await this.findTitle(size)
    if (!this.first) await this.findFirst(size)
    return { name: this.title || this.first, start: this.start ?? this.other?.label ?? null }
  }

  /** The last title between what is known and the end, searched backwards. */
  private async findTitle(size: number): Promise<void> {
    let end = -1 // of the last whole line
    let rest: Buffer = Buffer.alloc(0) // the start of a line whose front is not read yet
    for (let to = size; to > this.offset; ) {
      const from = Math.max(this.offset, to - CHUNK)
      const chunk = await readRange(this.file, from, to)
      to = from
      let bytes = rest.length ? Buffer.concat([chunk, rest]) : chunk
      if (end < 0) {
        const last = bytes.lastIndexOf(10)
        if (last < 0) {
          rest = bytes
          continue
        }
        end = from + last + 1
        bytes = bytes.subarray(0, last + 1)
      }
      // At a known line border the first line is whole; elsewhere it is kept for the next read.
      const start = from === this.offset ? 0 : bytes.indexOf(10) + 1
      const found = titleIn(bytes, start)
      if (found !== null) {
        this.title = found
        break
      }
      rest = start ? bytes.subarray(0, start) : bytes
    }
    if (end >= 0) this.offset = end
  }

  private async findFirst(size: number): Promise<void> {
    for (let length = CHUNK / 4; this.from < Math.min(size, FIRST_WITHIN); ) {
      const bytes = await readRange(this.file, this.from, Math.min(size, this.from + length))
      let start = 0
      for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
        const line = bytes.toString('utf8', start, end)
        start = end + 1
        if (!line.includes('"type":"user"') && ((this.other?.rank ?? 0) > 1 || !line.includes('"type":"assistant"'))) continue
        const r = parse(line)
        const words = wordsOf(r)
        this.first = shorten(words)
        if (this.first) {
          this.start = { t: 'entry.you', v: { text: short(words, 60) } }
          return
        }
        if ((this.other?.rank ?? 0) > 2) continue
        const other = otherStart(r)
        if (other && other.rank > (this.other?.rank ?? 0)) this.other = other
      }
      this.from += start
      if (start) continue
      if (this.from + length >= size) return // the last line is not whole yet
      length *= 4 // one line longer than this read
    }
  }
}

function titleIn(bytes: Buffer, start: number): string | null {
  for (let at = bytes.lastIndexOf(TITLE); at >= start; at = at ? bytes.lastIndexOf(TITLE, at - 1) : -1) {
    const r = parse(bytes.toString('utf8', bytes.lastIndexOf(10, at) + 1, bytes.indexOf(10, at)))
    if (r.type === 'custom-title' && typeof r.customTitle === 'string') return r.customTitle.replace(/\s+/g, ' ').trim()
  }
  return null
}
function parse(line: string): Record<string, any> {
  try {
    return JSON.parse(line) ?? {}
  } catch {
    return {} // not a whole record
  }
}
