// Who wrote a user turn: the person, or something else. Orca sends typed prompts, agent mail,
// automations and worker tasks the same way, so the wrapper around the text has to tell them apart.
import type { LogFile } from './log.ts'

/** One short line. Copied, because a slice would keep its whole parent text in memory. */
export function short(s: string, max = 40): string {
  const line = s.slice(0, max * 8).split(/\s+/).filter(Boolean).join(' ')
  const chars = [...line]
  return JSON.parse(JSON.stringify(chars.length > max ? chars.slice(0, max).join('') + '…' : line)) as string
}

export const isMail = (text: string): boolean => /^──── From: /m.test(text) || text.includes('[Agent mail. Status ')
const NOTE = /^\s*\[(Orca\b|Your (?:[A-Z]+\.md|memory\/)|The skills from\b|Agent mail\b)/
/** Notes followed by whole files, with nothing to mark where those end. */
const OPEN = /^\s*\[(Your SOUL\.md|Orca rules update|The skills from|Orca: you are in your first run)/

/** Splits Orca's notes from the prompt behind them. `sure` is false when the border cannot be told. */
export function notesOf(text: string): { notes: string; rest: string; sure: boolean } {
  let at = 0
  let sure = true
  while (NOTE.test(text.slice(at, at + 80))) {
    sure = !OPEN.test(text.slice(at, at + 80))
    let end = text.indexOf('\n\n', at + 1)
    // A list inside <<< and >>> may hold blank lines; the note goes on behind it.
    const list = /\n\n?<<<\n/g
    list.lastIndex = at
    const open = list.exec(text)
    if (open && (end < 0 || open.index <= end)) {
      const close = text.indexOf('\n>>>', open.index)
      end = close < 0 ? -1 : text.indexOf('\n\n', close)
    }
    if (end < 0) return { notes: text, rest: '', sure }
    at = end + 2
    if (sure) continue
    const next = /\n\n(?=\[(Orca\b|Your (?:[A-Z]+\.md|memory\/)|The skills from\b|Agent mail\b))/g
    next.lastIndex = end
    const more = next.exec(text)
    if (!more) return { notes: text, rest: '', sure: false }
    at = more.index + 2
  }
  return { notes: text.slice(0, at), rest: text.slice(at), sure }
}

const SYSTEM = /^(You are working inside Orca|Another Claude session sent|<task-notification>|\[SYSTEM NOTIFICATION|This session is being continued from|Tool loaded\.$|Look around: find what is waiting|Your owner answered your question|\[Your previous response had no visible|\[Request interrupted)/

export type Author = 'person' | 'other' | 'unclear'
export const authorOf = (r: Record<string, any>): Author => who(r).author
/** What the person wrote, without notes in front; empty when it is not theirs. */
export const wordsOf = (r: Record<string, any>): string => who(r).text
function who(r: Record<string, any>): { author: Author; text: string } {
  const other = { author: 'other' as const, text: '' }
  if (r.isMeta || r.isSidechain || r.forkedFrom || r.isCompactSummary) return other
  let content: unknown
  let origin: unknown = r.turnOrigin ?? r.origin?.kind
  if (r.type === 'user') {
    if (r.promptSource === 'system') return other
    content = r.message?.content
  } else if (r.type === 'attachment' && r.attachment?.type === 'queued_command') {
    if (r.attachment.commandMode !== 'prompt') return other
    content = r.attachment.prompt
    origin = r.attachment.origin?.kind ?? 'sdk'
  } else return other
  if (origin && origin !== 'human' && origin !== 'sdk') return other
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
  if (blocks.some((b) => b?.type === 'tool_result')) return other
  const texts = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string)
  if (texts.some((t) => isMail(t) || t.includes('[Orca sent this automation run'))) return other
  let unclear = false
  for (const t of texts) {
    const { rest, sure } = notesOf(t)
    const said = rest.trim()
    if (!sure) unclear = true
    else if (!said || SYSTEM.test(said)) continue
    else if (/^(<|\[(?!Image\b))/.test(said)) unclear = true
    else if (origin) return { author: 'person', text: said.replace(/\[Image #\d+\]/g, '').trim() }
    else unclear = true // no record of where it came from
  }
  return unclear ? { author: 'unclear', text: '' } : other
}

/** The bytes between two positions; fewer when the file ends earlier. */
export async function readRange(file: LogFile, from: number, to: number): Promise<Buffer> {
  const bytes = Buffer.alloc(to - from)
  let got = 0
  while (got < bytes.length) {
    const n = await file.readAt(bytes.subarray(got), from + got)
    if (!n) break
    got += n
  }
  return bytes.subarray(0, got)
}

/** When the person last wrote in one log. Searches from the end, then reads only what is added. */
export class PersonScan {
  private readonly file: LogFile
  private id = ''
  private offset = 0
  private found: number | null = null
  private queue: Promise<unknown> = Promise.resolve()
  constructor(file: LogFile) {
    this.file = file
  }
  last(): Promise<number | null> {
    const next = this.queue.then(() => this.scan())
    this.queue = next.catch(() => {})
    return next
  }
  private async scan(): Promise<number | null> {
    const { size, id } = await this.file.stat()
    if (id !== this.id || size < this.offset) {
      this.id = id
      this.found = null
      this.offset = 0
      for (let window = 1 << 18; ; window *= 4) {
        const from = Math.max(0, size - window)
        const { end, found } = await this.read(from, size, from > 0)
        this.offset = Math.max(this.offset, end)
        this.found = found
        // Past 16 MB from the end it is old enough not to matter.
        if (found || !from || window >= 1 << 24) break
      }
    } else if (size > this.offset) {
      const { end, found } = await this.read(this.offset, size, false)
      this.offset = end
      if (found && found >= (this.found ?? 0)) this.found = found
    }
    return this.found
  }
  /** Whole lines between two positions; `cut` drops a first line that starts earlier. */
  private async read(from: number, to: number, cut: boolean): Promise<{ end: number; found: number | null }> {
    const bytes = await readRange(this.file, from, to)
    let found: number | null = null
    let start = cut ? bytes.indexOf(10) + 1 || bytes.length : 0
    for (let end = bytes.indexOf(10, start); end >= 0; end = bytes.indexOf(10, start)) {
      const line = bytes.toString('utf8', start, end)
      start = end + 1
      if (!line.includes('"type":"user"') && !line.includes('"queued_command"')) continue
      try {
        const r = JSON.parse(line)
        const when = Number.isFinite(r.sentAtMs) && r.sentAtMs > 0 ? r.sentAtMs : typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : 0
        if (!when || when < (found ?? 0)) continue
        if (authorOf(r) === 'person') found = when
      } catch {
        // Not a whole record: skip it.
      }
    }
    return { end: from + start, found }
  }
}
