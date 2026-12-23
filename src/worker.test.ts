import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker.ts'
import { isSessionId, Misses, pieceOf, suggest } from './worker.ts'

test('only a plain session id can name a file', () => {
  assert.ok(isSessionId('12345678-1234-4123-8123-123456789abc'))
  for (const bad of ['../x', 'a/b', '', '..', '12345678-1234-4123-8123-123456789abc/../x', null, 3]) assert.ok(!isSessionId(bad))
})

test('pieces rejoin to the whole text, never cut an emoji, and stay under 1 MiB', () => {
  for (const whole of ['a😀'.repeat(200_000), '\u0001'.repeat(400_000), '字'.repeat(700_000), '']) {
    let at = 0, got = ''
    do {
      const p = pieceOf(whole, at)
      assert.ok(Buffer.byteLength(JSON.stringify(p)) < 1 << 20)
      assert.ok(!/[\ud800-\udbff]$/.test(p.text))
      got += p.text
      at = p.next ?? -1
    } while (at >= 0)
    assert.ok(got === whole)
  }
})

test('lists the focused workspace: open chats first, titles joined by id, no-id chats kept', async () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
  const agent = (sessionId: string | null, state = 'done', kind = 'claude', title: string | null = null) =>
    ({ terminalId: null, title, agent: kind, state, stateStartedAt: 5, sessionId, task: title ? { title: 'Task' } : null })
  const session = (n: number, updatedAt: number, running: boolean) =>
    ({ sessionId: id(n), agent: 'claude', title: n === 1 ? '[Orca: a note at the start' : `T${n}`, workspaceId: 'w', hostId: 'local', branch: null, createdAt: 1, updatedAt, messageCount: 1, totalTokens: 1, running })
  const host = mockHost({
    capabilities: ['workspace:read', 'agent:read', 'history:read'],
    results: {
      'workspace.readContext': { workspaceId: 'w', branch: '', displayName: 'Demo', terminals: [] },
      'workspace.list': { workspaces: [{ id: 'w', kind: 'worktree', name: 'Demo', project: 'shop', projectId: 'p', path: '/x', branch: null, hostId: 'local' }], truncated: false },
      'agents.list': { agents: [agent(id(1)), agent(id(2), 'working', 'claude', '✳ Tab name'), agent(null), agent(id(4), 'done', 'codex')] },
      'agent.listSessions': { sessions: [session(3, 99, false), session(2, 50, true), session(1, 40, true)], truncated: true }
    }
  })
  const worker = await mountWorker(main, { host })
  const got = (await worker.request('chats')) as { workspace: { name: string }; suggested: string; truncated: boolean; chats: { id: string | null; title: string; spare: string; open: boolean }[] }
  assert.equal(got.workspace.name, 'shop/Demo')
  assert.ok(got.truncated)
  assert.equal(got.suggested, id(2))
  assert.deepEqual(got.chats.map((c) => [c.id, c.title, c.spare, c.open]), [[id(2), 'Tab name', 'Task', true], [id(1), '', '', true], [null, '', '', true], [id(3), '', 'T3', false]])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(worker.logs, [])
  await worker.deactivate()
})

test('suggests nothing when no chat has an id', () => {
  assert.equal(suggest([{ id: null, title: '', spare: '', state: 'done', open: true, updatedAt: 1 }]), null)
})


test('leaves out no earlier session', async () => {
  const sessions = Array.from({ length: 60 }, (_, i) => ({
    sessionId: `00000000-0000-4000-8000-0000000000${10 + i}`, agent: 'claude', title: 'Home', workspaceId: 'w', hostId: 'local', branch: null, createdAt: 1, updatedAt: 100 - i, messageCount: 1, totalTokens: 1, running: false
  }))
  const host = mockHost({
    capabilities: ['workspace:read', 'agent:read', 'history:read'],
    results: {
      'workspace.readContext': { workspaceId: 'w', branch: '', displayName: 'Bot', terminals: [] },
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [{ terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: 5, sessionId: sessions[30]!.sessionId, task: null }] },
      'agent.listSessions': { sessions, truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  const got = (await worker.request('chats')) as { workspace: { name: string }; chats: { id: string; open: boolean }[] }
  assert.equal(got.workspace.name, 'Bot')
  assert.equal(got.chats.length, 60)
  assert.equal(new Set(got.chats.map((c) => c.id)).size, 60)
  assert.deepEqual(got.chats.filter((c) => c.open).map((c) => c.id), [got.chats[0]!.id])
  await worker.deactivate()
})

test('a log that was not found is looked for less and less often, but always again', () => {
  const misses = new Misses()
  let looked = 0
  for (let now = 0; now < 600_000; now += 2000)
    if (misses.due('a', now)) {
      looked++
      misses.add('a', now)
    }
  assert.ok(looked < 30, String(looked)) // of 300 polls
  assert.ok(misses.due('b', 0)) // each log on its own
  // A new chat's log is found within seconds, an old one's within half a minute.
  misses.add('b', 0)
  assert.ok(!misses.due('b', 1000))
  assert.ok(misses.due('b', 4000))
  assert.ok(misses.due('a', 600_000 + 30_000))
  misses.clear('a')
  assert.ok(misses.due('a', 600_000))
})
