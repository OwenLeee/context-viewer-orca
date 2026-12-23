// Reads one session log and rebuilds what each request sent. Keeps names, sizes and file positions
// in memory, never the text: opening an entry reads it from the log again.
import { createHash } from 'node:crypto'
import { split, stepTitle, toolLabel, weigh, type Block, type Entry, type Message } from './entries.ts'
import type { Compaction, EntriesAnswer, EntryRow, Kind, Label, Step, StepsAnswer } from './types.ts'

export interface LogFile {
  stat(): Promise<{ size: number; id: string }>
  readAt(into: Uint8Array, position: number): Promise<number>
}
/** Where a line is in the file. */
interface Line { at: number; length: number }
/** One content block: which line holds it, and where in that record. */
interface Part { line: Line; in: 'message' | 'rendered'; index: number }
interface Piece {
  part: Part
  /** Sorted-key JSON; dropped once the block is no longer recent. */
  json: string | null
  attached: boolean
  result: boolean
  call: string
}
interface Turn { reply: Piece[]; after: Piece[] }
type Source = { blob: Line } | { role: string; parts: Part[] }
type Row = Omit<Entry, 'text'> & { chars: number }
interface Known { source: Source; rows: Row[]; weight: Record<Kind, number>; sum: number }
interface Request { id: string; keep: number; tail: string[]; shape: string; kept: number; removed: number; rev: number }
interface Shape { line: Line; tools: number; weights: { tool: number; sys: number }; chars: { tool: number; sys: number } }

const HOT = 4
const MAX_ROWS = 2000
const zero = (): Record<Kind, number> => ({ tool: 0, sys: 0, start: 0, res: 0, chat: 0 })

/** Compact JSON with sorted keys: what Claude Code hashes. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}'
  }
  return JSON.stringify(v)
}
function sha(...parts: string[]): string {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest('hex')
}
const hashParts = (role: string, blocks: readonly string[]): string =>
  sha('{"content":[', blocks.join(','), `],"role":${JSON.stringify(role)}}`)
const blocksOf = (content: unknown): Block[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as Block[]) : []

/** Contiguous runs, longest first. Long turns try only near-whole and very short runs. */
function* runs<T>(all: T[]): Generator<T[]> {
  const n = all.length
  for (let size = n; size > 0; size--) {
    if (n > 12 && size < n - 2 && size > 3) continue
    for (let i = 0; i + size <= n; i++) yield all.slice(i, i + size)
  }
}
function* arrangements(after: Piece[], order: Map<string, number>): Generator<Piece[]> {
  const seen = new Set<string>()
  const at = (p: Piece) => order.get(p.call) ?? Infinity
  const byCall = (a: Piece, b: Piece) => (at(a) === at(b) ? 0 : at(a) - at(b))
  for (const pool of [after.filter((p) => !p.attached), after]) {
    const results = pool.filter((p) => p.result), others = pool.filter((p) => !p.result)
    for (const arranged of [pool, [...results, ...others], [...[...results].sort(byCall), ...others]]) {
      const key = arranged.map((p) => after.indexOf(p)).join()
      if (!arranged.length || seen.has(key)) continue
      seen.add(key)
      yield arranged
    }
  }
}

let epochs = 0

export class SessionLog {
  private epoch = ''
  private rev = 0
  private offset = 0
  private fileId = ''
  private queue: Promise<void> = Promise.resolve()

  private seen = new Set<string>()
  private turns = new Map<string, Turn>()
  private hot: Turn[] = []
  private order = new Map<string, number>()
  private toolNames = new Map<string, Label>()
  private known = new Map<string, Known>()
  /** Wanted but not found yet; true once the whole log was searched. */
  private wanted = new Map<string, boolean>()
  private requests: Request[] = []
  private length = 0
  private totals = new Map<string, number>()
  private shapes = new Map<string, Shape>()
  private marks: number[] = []

  private readonly file: LogFile

  constructor(file: LogFile) {
    this.file = file
    this.reset()
  }

  private reset(): void {
    this.epoch = `${Date.now().toString(36)}-${++epochs}`
    this.rev = this.offset = this.length = 0
    this.seen = new Set()
    const first: Turn = { reply: [], after: [] }
    this.turns = new Map([['', first]])
    this.hot = [first]
    this.order = new Map(); this.toolNames = new Map(); this.known = new Map(); this.wanted = new Map()
    this.totals = new Map(); this.shapes = new Map()
    this.requests = []; this.marks = []
  }

  /** Reads what was added since last time. Calls queue up, so no line is read twice. */
  refresh(): Promise<void> {
    const next = this.queue.then(() => this.read())
    this.queue = next.catch(() => {})
    return next
  }

  private async read(): Promise<void> {
    const { size, id } = await this.file.stat()
    if (size < this.offset || (this.fileId && id !== this.fileId)) this.reset()
    this.fileId = id
    if (size === this.offset) return
    this.rev++
    const chunk = Buffer.alloc(Math.min(size - this.offset, 1 << 20))
    let position = this.offset
    let held: Buffer[] = []
    while (position < size) {
      const n = await this.file.readAt(chunk.subarray(0, Math.min(chunk.length, size - position)), position)
      if (!n) break
      let from = 0
      for (let end = chunk.indexOf(10); end >= 0 && end < n; end = chunk.indexOf(10, from)) {
        const tail = chunk.subarray(from, end)
        const line = held.length ? Buffer.concat([...held, tail]) : tail
        held = []
        this.take(line.toString('utf8'), { at: this.offset, length: line.length })
        this.offset += line.length + 1
        from = end + 1
      }
      // Copied: the chunk is reused. An unfinished last line is dropped here and read again whole.
      if (from < n) held.push(Buffer.from(chunk.subarray(from, n)))
      position += n
    }
    this.match(this.hot)
    await this.searchAll()
  }

  private take(json: string, line: Line): void {
    let r: Record<string, any>
    try {
      r = JSON.parse(json)
    } catch {
      return
    }
    if (!r || typeof r !== 'object') return
    if (typeof r.uuid === 'string') {
      if (this.seen.has(r.uuid)) return
      this.seen.add(r.uuid)
    }
    if (r.type === 'api-request-blob' && r.message) this.takeBlob(r.hash, r.message, line)
    else if (r.type === 'api-request-shape' && r.shape) {
      const { tool, sys } = shapeTexts(r.shape)
      this.shapes.set(r.shapeHash, {
        line, tools: r.shape.tools?.length ?? 0,
        weights: { tool: weigh(tool), sys: weigh(sys) }, chars: { tool: tool.length, sys: sys.length }
      })
    } else if (r.type === 'api-request' && Array.isArray(r.tail)) this.takeRequest(r)
    else if (r.type === 'system' && r.subtype === 'compact_boundary') {
      if (this.marks.at(-1) !== this.requests.length) this.marks.push(this.requests.length)
    } else if (r.type === 'assistant' && r.message) this.takeReply(r, line)
    else if (r.type === 'user' && r.message)
      this.hot.at(-1)!.after.push(...blocksOf(r.message.content).map((b, index) => piece(b, { line, in: 'message', index }, false)))
    else if (r.type === 'attachment' && Array.isArray(r.rendered))
      r.rendered.forEach((x: { content?: unknown }, index: number) => {
        const [b, extra] = blocksOf(x?.content)
        if (b && !extra) this.hot.at(-1)!.after.push(piece(b, { line, in: 'rendered', index }, true))
      })
  }

  private takeBlob(hash: string, message: Record<string, unknown>, line: Line): void {
    if (this.known.has(hash)) return
    const content = blocksOf(message.content)
    if (sha(canonical({ ...message, content })) !== hash && sha(canonical(message)) !== hash) return
    this.learn(hash, { blob: line }, { role: String(message.role), content })
  }

  private takeRequest(r: Record<string, any>): void {
    const keep = Math.min(Number(r.keep) || 0, this.length)
    const { length: i } = this.requests
    const compacted = this.marks.at(-1) === i
    this.requests.push({
      id: r.id, keep, tail: r.tail, shape: r.shapeHash, kept: this.length,
      removed: compacted ? 0 : this.length - keep, rev: this.rev
    })
    this.length = keep + r.tail.length
    for (const h of r.tail) if (!this.known.has(h) && !this.wanted.has(h)) this.wanted.set(h, false)
    this.match(this.hot)
  }

  private takeReply(r: Record<string, any>, line: Line): void {
    const m = r.message
    let turn = this.turns.get(m.id)
    if (!turn) {
      this.turns.set(m.id, (turn = { reply: [], after: [] }))
    }
    if (this.hot.at(-1) !== turn) {
      // Look for what is wanted while the old turn's text is still in memory.
      this.match(this.hot)
      this.hot = [...this.hot.filter((t) => t !== turn), turn]
      while (this.hot.length > HOT) for (const p of both(this.hot.shift()!)) p.json = null
    }
    blocksOf(m.content).forEach((b, index) => {
      if (b.type === 'tool_use' && typeof b.id === 'string') {
        this.order.set(b.id, this.order.size)
        this.toolNames.set(b.id, toolLabel(String(b.name), b.input))
      }
      turn!.reply.push(piece(b, { line, in: 'message', index }, false))
    })
    const u = m.usage
    if (r.requestRef && u) {
      const total = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
      if (total > 0) this.setTotal(r.requestRef, total)
    }
  }

  private setTotal(id: string, total: number): void {
    if (this.totals.get(id) === total) return
    this.totals.set(id, total)
    const i = this.requests.findLastIndex((q) => q.id === id)
    if (i < 0) return
    // The next known step's difference depends on this one too.
    for (const q of this.requests.slice(i)) {
      q.rev = this.rev
      if (q.id !== id && this.totals.has(q.id)) break
    }
  }

  private learn(hash: string, source: Source, message: Message): void {
    const weight = zero()
    let sum = 0
    const rows = split(message, (id) => this.toolNames.get(id)).map(({ text, ...row }) => {
      weight[row.kind] += row.weight
      sum += row.weight
      return { ...row, chars: text.length }
    })
    this.known.set(hash, { source, rows, weight, sum })
    if (!this.wanted.delete(hash)) return
    for (const q of this.requests) if (q.rev !== this.rev && q.tail.includes(hash)) q.rev = this.rev
  }

  /** Accepts a rebuilt message only when its hash is one a request asked for. */
  private match(turns: Turn[]): void {
    const attempt = (role: string, pieces: Piece[]) => {
      const hash = hashParts(role, pieces.map((p) => p.json!))
      if (!this.wanted.has(hash)) return
      const content = pieces.map((p) => JSON.parse(p.json!) as Block)
      this.learn(hash, { role, parts: pieces.map((p) => p.part) }, { role, content })
    }
    for (let t = turns.length - 1; t >= 0 && this.wanted.size; t--) {
      const turn = turns[t]!
      for (let n = turn.reply.length; n > 0 && this.wanted.size; n--) attempt('assistant', turn.reply.slice(0, n))
      for (const arranged of arrangements(turn.after, this.order)) {
        if (!this.wanted.size) return
        for (const run of runs(arranged)) {
          if (!this.wanted.size) return
          attempt('user', run)
        }
      }
    }
  }

  /** For messages from far back: reads every older turn again, once per message. */
  private async searchAll(): Promise<void> {
    if (![...this.wanted.values()].includes(false)) return
    const cold = [...this.turns.values()].filter((t) => !this.hot.includes(t)).reverse()
    for (const turn of cold) {
      if (!this.wanted.size) return
      const pieces = both(turn)
      for (const p of pieces) p.json = canonical(await this.block(p.part))
      this.match([turn])
      for (const p of pieces) p.json = null
    }
    for (const h of this.wanted.keys()) this.wanted.set(h, true)
  }

  private async record(line: Line): Promise<Record<string, any>> {
    const into = Buffer.alloc(line.length)
    let got = 0
    while (got < line.length) {
      const n = await this.file.readAt(into.subarray(got), line.at + got)
      if (!n) break
      got += n
    }
    return JSON.parse(into.toString('utf8'))
  }
  private async block(part: Part): Promise<Block> {
    const r = await this.record(part.line)
    return part.in === 'message' ? blocksOf(r.message.content)[part.index]! : blocksOf(r.rendered[part.index].content)[0]!
  }

  private total(i: number): number | null {
    return this.totals.get(this.requests[i]?.id ?? '') ?? null
  }

  /** Steps that changed after `since`, and every compaction. */
  steps(since: number): StepsAnswer {
    const steps: Step[] = []
    let last = 0, from = 0
    this.requests.forEach((q, i) => {
      const total = this.total(i)
      if (q.rev > since) {
        const rows = q.tail.flatMap((h) => this.known.get(h)?.rows ?? [])
        const missing = q.tail.filter((h) => !this.known.has(h)).length
        const shape = this.newShape(i)
        steps.push({
          n: i + 1, title: rows.length || !missing ? stepTitle(rows) : { t: 'entry.missing' }, total,
          added: total === null ? null : total - last, from: total === null ? 0 : from,
          count: rows.length + missing + (shape ? 2 : 0), missing, removed: q.removed, rev: q.rev
        })
      }
      if (total !== null) [last, from] = [total, i + 1]
    })
    const compactions: Compaction[] = this.marks.map((at) => {
      const known = this.requests.map((_, i) => this.total(i))
      return { at, before: known.slice(0, at).findLast((t) => t !== null) ?? null, after: known.slice(at).find((t) => t !== null) ?? null }
    })
    const status = this.requests.length ? 'ok' : this.turns.size > 1 ? 'unsupported' : 'empty'
    return { status, epoch: this.epoch, rev: this.rev, count: this.requests.length, steps, more: false, compactions }
  }

  private newShape(i: number): Shape | undefined {
    const q = this.requests[i]!
    return i && this.requests[i - 1]!.shape === q.shape ? undefined : this.shapes.get(q.shape)
  }

  /** The rows a step added, and how the whole context divides at that step. */
  entries(i: number): EntriesAnswer {
    const q = this.requests[i]
    if (!q) return { epoch: this.epoch, items: [], more: 0, cats: zero() }
    let messages: string[] = []
    for (const r of this.requests.slice(0, i + 1)) {
      messages.length = r.keep
      for (const h of r.tail) messages.push(h)
    }
    const cats = zero()
    const shape = this.shapes.get(q.shape)
    if (shape) { cats.tool += shape.weights.tool; cats.sys += shape.weights.sys }
    for (const h of messages) {
      const k = this.known.get(h)
      if (k) for (const kind of Object.keys(cats) as Kind[]) cats[kind] += k.weight[kind]
    }
    const sum = Object.values(cats).reduce((a, b) => a + b, 0) || 1
    const total = this.total(i)
    const whole = total === null ? 1 : total / sum
    for (const kind of Object.keys(cats) as Kind[]) cats[kind] = Math.round(cats[kind] * whole)

    // Share out the exact increase; when the list was replaced, use the whole context's rate.
    const fresh = this.newShape(i)
    const before = this.requests.slice(0, i).findLast((r) => this.totals.has(r.id))
    const added = total !== null && before ? total - this.totals.get(before.id)! : 0
    const adds = q.tail.reduce((n, h) => n + (this.known.get(h)?.sum ?? 0), 0)
    const rate = !fresh && before === this.requests[i - 1] && q.keep === q.kept && added > 0 && adds ? added / adds : whole
    const tokens = (w: number) => (total === null ? null : Math.max(1, Math.round(w * rate)))

    const items: EntryRow[] = []
    if (fresh) {
      items.push({ ref: `s:${q.shape}:tool`, kind: 'tool', label: { t: i ? 'entry.toolsAgain' : 'entry.tools', v: { n: fresh.tools } }, tokens: tokens(fresh.weights.tool), chars: fresh.chars.tool })
      items.push({ ref: `s:${q.shape}:sys`, kind: 'sys', label: { t: i ? 'entry.promptAgain' : 'entry.prompt' }, tokens: tokens(fresh.weights.sys), chars: fresh.chars.sys })
    }
    q.tail.forEach((h) => {
      const k = this.known.get(h)
      if (!k) items.push({ ref: `m:${h}:0`, kind: 'res', label: { t: 'entry.missing' }, tokens: null, chars: 0, missing: true })
      else k.rows.forEach((r, n) => items.push({ ref: `m:${h}:${n}`, kind: r.kind, label: r.label, ...(r.notes ? { notes: r.notes } : {}), tokens: tokens(r.weight), chars: r.chars }))
    })
    return { epoch: this.epoch, items: items.slice(0, MAX_ROWS), more: Math.max(0, items.length - MAX_ROWS), cats }
  }

  /** The original text of one row, read from the log now; null when it cannot be proved. */
  async text(ref: string): Promise<string | null> {
    const [type, hash = '', which = ''] = ref.split(':')
    if (type === 's') {
      const shape = this.shapes.get(hash)
      if (!shape || (which !== 'tool' && which !== 'sys')) return null
      return shapeTexts((await this.record(shape.line)).shape)[which]
    }
    const k = type === 'm' ? this.known.get(hash) : undefined
    if (!k) return null
    let message: Message
    if ('blob' in k.source) {
      const m = (await this.record(k.source.blob)).message
      message = { role: m.role, content: blocksOf(m.content) }
    } else {
      const content: Block[] = []
      for (const part of k.source.parts) content.push(await this.block(part))
      message = { role: k.source.role, content }
    }
    return split(message, (id) => this.toolNames.get(id))[Number(which)]?.text ?? null
  }
}

const both = (t: Turn): Piece[] => [...t.reply, ...t.after]
const piece = (b: Block, part: Part, attached: boolean): Piece => ({
  part, attached, json: canonical(b), result: b.type === 'tool_result', call: typeof b.tool_use_id === 'string' ? b.tool_use_id : ''
})
function shapeTexts(shape: { system?: unknown; tools?: Record<string, unknown>[] }): { tool: string; sys: string } {
  return {
    tool: (shape.tools ?? []).map((t) => `## ${t.name}\n${t.description ?? ''}\n${JSON.stringify(t.input_schema ?? {}, null, 2)}`).join('\n\n'),
    sys: blocksOf(shape.system).map((b) => String(b.text ?? '')).join('\n\n────\n\n')
  }
}
