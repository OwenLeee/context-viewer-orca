// Made-up session logs for the tests. Hashes are computed here, apart from the code under test.
import { createHash } from 'node:crypto'

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => sorted(x))
  if (!v || typeof v !== 'object') return v
  const o = v as Record<string, unknown>
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])]))
}
export const hashOf = (message: unknown): string =>
  createHash('sha256').update(JSON.stringify(sorted(message))).digest('hex')

export const text = (t: string) => ({ type: 'text', text: t })
export const call = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
export const result = (id: string, content: unknown) => ({ type: 'tool_result', tool_use_id: id, content })

/** Builds a log line by line, as Claude Code appends it. */
export class Fixture {
  lines: string[] = []
  private uuid = 0
  add(record: object): this {
    this.lines.push(JSON.stringify(record))
    return this
  }
  user(...content: unknown[]): this {
    return this.add({ type: 'user', uuid: `u${++this.uuid}`, message: { role: 'user', content } })
  }
  attachment(role: 'user' | 'system', content: string): this {
    return this.add({ type: 'attachment', uuid: `u${++this.uuid}`, renderedRole: role, rendered: [{ content }] })
  }
  /** One record per block, sharing the message id. */
  assistant(id: string, request: string, total: number, ...content: unknown[]): this {
    for (const block of content)
      this.add({
        type: 'assistant',
        uuid: `u${++this.uuid}`,
        requestRef: request,
        message: {
          id,
          role: 'assistant',
          content: [block],
          usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: total - 3 }
        }
      })
    return this
  }
  blob(message: object): this {
    return this.add({ type: 'api-request-blob', hash: hashOf(message), message })
  }
  shape(hash: string): this {
    return this.add({
      type: 'api-request-shape',
      shapeHash: hash,
      shape: {
        system: [text('You are a test.')],
        tools: [{ name: 'Read', description: 'Reads a file', input_schema: { type: 'object' } }]
      }
    })
  }
  request(id: string, keep: number, tail: object[], shapeHash = 's1'): this {
    return this.add({ type: 'api-request', id, keep, tail: tail.map(hashOf), shapeHash })
  }
  compact(): this {
    return this.add({ type: 'system', subtype: 'compact_boundary', uuid: `u${++this.uuid}`, compactMetadata: { postTokens: 1 } })
  }
  toString(): string {
    return this.lines.map((l) => l + '\n').join('')
  }
}

/** An in-memory file that counts what is read from it. */
export class MemoryFile {
  bytes = Buffer.alloc(0)
  id = 'a'
  read = 0
  constructor(content = '') {
    this.append(content)
  }
  append(content: string | Buffer): void {
    this.bytes = Buffer.concat([this.bytes, Buffer.from(content as string)])
  }
  async stat() {
    return { size: this.bytes.length, id: this.id }
  }
  async readAt(into: Uint8Array, position: number): Promise<number> {
    const n = this.bytes.copy(into, 0, position, position + into.length)
    this.read += n
    return n
  }
}

export const user = (...content: unknown[]) => ({ role: 'user', content })
export const assistant = (...content: unknown[]) => ({ role: 'assistant', content })

/** Two steps: a prompt, then an assistant tool call and its result, neither with a blob. */
export function twoSteps(): Fixture {
  const ask = user(text('請讀 notes.txt'))
  const reply = [text('好，我讀。'), call('t1', 'Read', { file_path: '/x/notes.txt' })]
  return new Fixture()
    .shape('s1')
    .user(...ask.content)
    .blob(ask)
    .request('r1', 0, [ask])
    .assistant('m1', 'r1', 1000, ...reply)
    .user(result('t1', '筆記內容'))
    .request('r2', 1, [assistant(...reply), user(result('t1', '筆記內容'))])
    .assistant('m2', 'r2', 1200, text('讀完。'))
}
