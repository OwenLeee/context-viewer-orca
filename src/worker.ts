// Reads session logs under ~/.claude/projects for the panel. Opens them read-only; writes nothing,
// logs nothing, starts nothing and uses no network.
import { constants } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { SessionLog, type LogFile } from './log.ts'
import { authorOf, PersonScan } from './author.ts'
import { ranked } from './follow.ts'
import { NameScan, workspaceName } from './names.ts'
import type { About, Chat, ChatList, Packed, Piece, StepsAnswer } from './types.ts'

const ROOT = join(homedir(), '.claude', 'projects')
const SESSIONS = 200
const PROJECT_MS = 60_000
const OPEN_LOGS = 2
const SCANS = 300
const STEPS_PER_PAGE = 1000

export const isSessionId = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)

/** The newest log with this name. Links are skipped, so nothing outside the folder is read. */
async function findLog(id: string): Promise<string | null> {
  const dirs = (await readdir(ROOT, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory())
  const all = await Promise.all(
    dirs.map(async (dir) => {
      const path = join(ROOT, dir.name, `${id}.jsonl`)
      const s = await lstat(path).catch(() => null)
      return s?.isFile() ? [{ path, at: s.mtimeMs }] : []
    })
  )
  return all.flat().sort((a, b) => b.at - a.at)[0]?.path ?? null
}

/** Logs that were not found. Each is looked for again after 2 s, then 4 s, up to every 30 s. */
export class Misses {
  private readonly all = new Map<string, { next: number; wait: number }>()
  due(id: string, now = Date.now()): boolean {
    return now >= (this.all.get(id)?.next ?? 0)
  }
  add(id: string, now = Date.now()): void {
    const wait = Math.min((this.all.get(id)?.wait ?? 1000) * 2, 30_000)
    this.all.delete(id)
    this.all.set(id, { next: now + wait, wait })
    if (this.all.size > 1000) this.all.delete(this.all.keys().next().value!)
  }
  clear(id: string): void {
    this.all.delete(id)
  }
}

export class DiskFile implements LogFile {
  private handle: Promise<FileHandle> | null = null
  private closed = false
  private readonly path: string
  constructor(path: string) {
    this.path = path
  }
  private file(): Promise<FileHandle> {
    // A read still under way when the chat is dropped must not open the file again.
    if (this.closed) return Promise.reject(new Error('closed'))
    return (this.handle ??= open(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)))
  }
  async release(): Promise<void> {
    const h = this.handle
    this.handle = null
    await (await h?.catch(() => null))?.close().catch(() => {})
  }
  async stat() {
    const now = await lstat(this.path)
    let s = await (await this.file()).stat()
    if (s.ino !== now.ino) {
      await this.release() // replaced on disk: read the new file
      s = await (await this.file()).stat()
    }
    return { size: s.size, id: String(s.ino) }
  }
  async readAt(into: Uint8Array, position: number): Promise<number> {
    return (await (await this.file()).read(into, 0, into.length, position)).bytesRead
  }
  async close(): Promise<void> {
    this.closed = true
    await this.release()
  }
}

/** A slice whose JSON stays well under 1 MiB even if every character needs escaping. */
export function pieceOf(text: string, from: number): Piece {
  const start = Math.max(0, Math.min(from, text.length))
  let end = Math.min(start + 150_000, text.length)
  const last = text.charCodeAt(end - 1)
  if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
  return { text: text.slice(start, end), next: end < text.length ? end : null, length: text.length }
}

/** The open chat that changed most recently. */
export function suggest(chats: Chat[]): string | null {
  const usable = chats.filter((c) => c.id)
  const pool = usable.some((c) => c.open) ? usable.filter((c) => c.open) : usable
  return pool.reduce<Chat | null>((a, b) => (a && (a.updatedAt ?? 0) >= (b.updatedAt ?? 0) ? a : b), null)?.id ?? null
}

/** A terminal's title without the mark an agent puts in front of it. */
const tabName = (title: string | null): string => {
  const name = (title ?? '').replace(/^[^\p{L}\p{N}\[(<]+/u, '').trim()
  return /^(claude( code)?|terminal( \d+)?|zsh|bash|fish)$/i.test(name) ? '' : name
}
/** How a chat began, unless that was a note, mail or task from Orca. */
const beginning = (title = ''): string =>
  authorOf({ type: 'user', turnOrigin: 'human', message: { content: title } }) === 'person' ? title : ''

async function chatList(orca: OrcaWorkerApi, project: (id?: string) => Promise<string | null>): Promise<ChatList> {
  const context = await orca.host.call('workspace.readContext')
  if (!context) return { workspace: null, chats: [], suggested: null, truncated: false }
  const { agents } = await orca.host.call('agents.list')
  const scope = context.workspaceId ? { workspaceId: context.workspaceId } : {}
  const past = await orca.host
    .call('agent.listSessions', { ...scope, limit: SESSIONS })
    .catch(() => orca.host.call('agent.listSessions', scope)) // in case Orca takes no limit this high
    .catch(() => ({ sessions: [], truncated: false }))
  const sessions = new Map(past.sessions.filter((s) => s.agent === 'claude').map((s) => [s.sessionId, s]))
  const chats: Chat[] = []
  for (const a of agents) {
    if (a.agent !== 'claude') continue
    const id = isSessionId(a.sessionId) ? a.sessionId : null
    if (id && chats.some((c) => c.id === id)) continue
    const s = id ? sessions.get(id) : undefined
    chats.push({ id, title: tabName(a.title), spare: a.task?.title || beginning(s?.title), state: a.state, open: true, updatedAt: Math.max(s?.updatedAt ?? 0, a.stateStartedAt) })
  }
  chats.sort((a, b) => Number(!a.id) - Number(!b.id) || b.updatedAt! - a.updatedAt!)
  if (context.workspaceId)
    for (const s of [...sessions.values()].filter((s) => isSessionId(s.sessionId) && !chats.some((c) => c.id === s.sessionId)))
      chats.push({ id: s.sessionId, title: '', spare: beginning(s.title), state: null, open: false, updatedAt: s.updatedAt })
  return {
    workspace: { id: context.workspaceId ?? context.displayName, name: workspaceName(context.displayName, await project(context.workspaceId)) },
    chats, suggested: suggest(chats), truncated: !!context.workspaceId && past.truncated
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const logs = new Map<string, { file: DiskFile; log: SessionLog }>()
  const people = new Map<string, { path: string; file: DiskFile; person: PersonScan; name: NameScan; seen: string; about: Omit<About, 'id'> }>()
  const misses = new Misses()
  let line: Promise<unknown> = Promise.resolve()
  let opened: { key: string; text: string } | null = null

  let projects: { at: number; names: Map<string, string | null> } | null = null
  /** The project a workspace belongs to; a bot's has none. */
  async function projectOf(id?: string): Promise<string | null> {
    if (!id) return null
    if (!projects?.names.has(id) || Date.now() - projects.at > PROJECT_MS) {
      const got = await orca.host.call('workspace.list').catch(() => null)
      if (got) projects = { at: Date.now(), names: new Map(got.workspaces.map((w) => [w.id, w.project ?? null])) }
    }
    return projects?.names.get(id) ?? null
  }

  async function logOf(id: unknown): Promise<SessionLog | null> {
    if (!isSessionId(id)) return null
    let entry = logs.get(id)
    if (!entry) {
      const path = await findLog(id)
      if (!path) return null
      misses.clear(id)
      const file = new DiskFile(path)
      entry = logs.get(id) ?? { file, log: new SessionLog(file) }
    }
    logs.delete(id)
    logs.set(id, entry) // most recently used last
    for (const [old, e] of logs) {
      if (logs.size <= OPEN_LOGS) break
      logs.delete(old)
      void e.file.close()
    }
    return entry.log
  }

  orca.panels.handle('chats', () => chatList(orca, projectOf))

  orca.panels.handle('steps', async ({ id, epoch, since, skip = 0 }): Promise<Packed<StepsAnswer, 'steps'>> => {
    const log = await logOf(id)
    if (!log) return { status: 'nolog', epoch: '', rev: 0, count: 0, steps: '[]', more: false, compactions: [] }
    if (!skip) await log.refresh()
    let answer = log.steps(since ?? 0)
    // A different epoch means the log was read from the start again: send everything.
    if (since && answer.epoch !== epoch) answer = log.steps(0)
    const steps = answer.steps.slice(skip, skip + STEPS_PER_PAGE)
    // As one string: Orca also limits how many objects an answer may hold.
    return { ...answer, steps: JSON.stringify(steps), more: skip + steps.length < answer.steps.length }
  })

  orca.panels.handle('entries', async ({ id, step }) => {
    const got = (await logOf(id))?.entries(Number(step))
    return got ? { ...got, items: JSON.stringify(got.items) } : null
  })

  /** The name of one chat, and when the person last wrote there. A log that did not change is not opened. */
  async function about(id: string): Promise<About | null> {
    let p = people.get(id)
    if (!p) {
      if (!misses.due(id)) return null
      const path = await findLog(id)
      if (!path) {
        misses.add(id)
        return null
      }
      misses.clear(id)
      const file = new DiskFile(path)
      p = { path, file, person: new PersonScan(file), name: new NameScan(file), seen: '', about: { name: '', at: null, start: null } }
    }
    people.delete(id)
    people.set(id, p) // most recently used last
    if (people.size > SCANS) people.delete(people.keys().next().value!)
    try {
      const s = await lstat(p.path)
      const now = `${s.ino} ${s.size}`
      if (now !== p.seen) {
        p.about = { ...(await p.name.read()), at: await p.person.last() }
        p.seen = now
      }
      return { id, ...p.about }
    } catch {
      people.delete(id) // moved or removed: look for it again next time
      return null
    } finally {
      await p.file.release()
    }
  }
  orca.panels.handle('about', ({ ids }): Promise<About[]> => {
    // One at a time, so that at most one log is open for this.
    const next = line.then(async () => {
      const all: About[] = []
      for (const id of ids.filter(isSessionId).slice(0, SCANS)) {
        const found = await about(id)
        if (found) all.push(found)
      }
      return ranked(all)
    })
    line = next.catch(() => {})
    return next
  })

  orca.panels.handle('text', async ({ id, ref, from }): Promise<Piece | null> => {
    const key = `${id} ${ref}`
    if (opened?.key !== key || !from) {
      const text = (await (await logOf(id))?.text(String(ref))) ?? null
      if (text === null) return null
      opened = { key, text }
    }
    const piece = pieceOf(opened.text, Number(from) || 0)
    if (piece.next === null) opened = null
    return piece
  })
}
