import { assert, describe, test } from 'orca/testing'
import { wordsOf, authorOf, notesOf, PersonScan } from './author.ts'
import { MemoryFile } from './fixture.ts'

const T0 = 1_800_000_000_000
let n = 0
const said = (text: unknown, at: number, extra: object = {}) => ({
  type: 'user', uuid: `p${++n}`, promptSource: 'sdk', turnOrigin: 'sdk', entrypoint: 'orca', sentAtMs: T0 + at,
  timestamp: new Date(T0 + at).toISOString(), message: { role: 'user', content: typeof text === 'string' ? [{ type: 'text', text }] : text }, ...extra
})
const MAIL = '──── From: WORKER (worker_1) (worker_done) ────\nSubject: Done\n\nPROVEN\n\nall good\n[Agent mail. Status never wakes: x]'
const LIST = '[Orca: your other chats active in the last 24 h.]\n<<<\nchat:1  "x"\n\nmore\n>>>'

describe('who wrote it', () => {
  test('the person, with or without Orca notes in front', () => {
    assert.equal(authorOf(said('幫我改', 0)), 'person')
    assert.equal(authorOf(said(`${LIST}\n\n[Orca: you have no live work now.]\n\n幫我改`, 0)), 'person')
    assert.equal(authorOf(said('[Image #1] 睇下', 0)), 'person')
    assert.equal(authorOf(said('[Your memory/ topic files changed outside this chat.]\nmemory/x.md: Topic\n\n幫手', 0)), 'person')
    assert.equal(authorOf(said('hi', 0, { promptSource: 'typed', turnOrigin: 'human', entrypoint: 'cli' })), 'person')
  })
  test('mail, automations, workers and system turns are not the person', () => {
    for (const t of [MAIL, `[Orca: Item #1 is In progress.]\n${MAIL}`, `${LIST}\n\n${MAIL}`, '[Orca sent this automation run. No person sent a new message.]\n\n每日報告',
      'You are working inside Orca, a multi-agent IDE.', 'Another Claude session sent a message:\nx', '<task-notification>x', 'This session is being continued from a previous conversation', LIST,
      "Look around: find what is waiting on your owner", 'Your owner answered your question, and the item moved'])
      assert.equal(authorOf(said(t, 0)), 'other', t.slice(0, 40))
    assert.equal(authorOf(said('x', 0, { isMeta: true })), 'other')
    assert.equal(authorOf(said('x', 0, { turnOrigin: 'peer', promptSource: 'system' })), 'other')
    assert.equal(authorOf(said('x', 0, { isSidechain: true })), 'other')
    assert.equal(authorOf(said('x', 0, { forkedFrom: { sessionId: 'a' } })), 'other')
    assert.equal(authorOf(said([{ type: 'tool_result', tool_use_id: 't', content: 'x' }], 0)), 'other')
  })
  test('unclear when a note is followed by whole files, or by unknown markup', () => {
    assert.equal(authorOf(said('[Your SOUL.md was updated; x.]\n\n# Bot\n\nrules\n\nhello', 0)), 'unclear')
    assert.equal(authorOf(said('<something-new>hi', 0)), 'unclear')
    // A closed note after the files shows where the prompt starts.
    assert.equal(authorOf(said(`[Your SOUL.md was updated; x.]\n\n# Bot\n\n${LIST}\n\n幫手`, 0)), 'person')
  })
  test('messages sent while the AI was working count too', () => {
    const queued = (prompt: unknown, commandMode = 'prompt') => ({ type: 'attachment', uuid: 'q', timestamp: new Date(T0).toISOString(), attachment: { type: 'queued_command', prompt, commandMode } })
    assert.equal(authorOf(queued([{ type: 'text', text: '等等' }])), 'person')
    assert.equal(authorOf(queued(MAIL)), 'other')
    assert.equal(authorOf(queued('x', 'task-notification')), 'other')
  })
  test('gives the words themselves, without notes or image marks', () => {
    assert.equal(wordsOf(said(`${LIST}\n\n[Image #1] 幫我\n改`, 0)), '幫我\n改')
    assert.equal(wordsOf(said([{ type: 'text', text: '[Image #1]' }], 0)), '')
    assert.equal(wordsOf(said(MAIL, 0)), '')
  })
  test('notes and words rejoin to the original', () => {
    const t = `${LIST}\n\n你好\n\n再見`
    const { notes, rest, sure } = notesOf(t)
    assert.equal(notes + rest, t)
    assert.equal(rest, '你好\n\n再見')
    assert.ok(sure)
  })
})

describe('last message from the person', () => {
  const lines = (...r: object[]) => r.map((x) => JSON.stringify(x) + '\n').join('')
  const filler = (kb: number) => lines({ type: 'assistant', message: { content: 'x'.repeat(kb * 1024) } })
  test('finds it from the end, without reading a long log', async () => {
    const file = new MemoryFile(filler(3000) + lines(said('舊', 1), said('新', 5), said(MAIL, 9)) + filler(20))
    const scan = new PersonScan(file)
    assert.equal(await scan.last(), T0 + 5)
    assert.ok(file.read < 600_000, String(file.read))
  })
  test('looks further back when the end has none, then only at new bytes', async () => {
    const file = new MemoryFile(lines(said('舊', 1)) + filler(1500))
    const scan = new PersonScan(file)
    assert.equal(await scan.last(), T0 + 1)
    file.read = 0
    const more = lines(said(MAIL, 7))
    file.append(more)
    assert.equal(await scan.last(), T0 + 1)
    assert.equal(file.read, Buffer.byteLength(more))
    const half = lines(said('幫手', 8))
    file.append(half.slice(0, 30))
    assert.equal(await scan.last(), T0 + 1)
    file.append(half.slice(30))
    assert.equal(await scan.last(), T0 + 8)
  })
  test('gives nothing when there is none, and starts again on a new file', async () => {
    const file = new MemoryFile(lines(said(MAIL, 1)))
    const scan = new PersonScan(file)
    assert.equal(await scan.last(), null)
    file.id = 'b'
    file.bytes = Buffer.from(lines(said('hi', 3)))
    assert.equal(await scan.last(), T0 + 3)
  })
  test('odd records are passed over, and an odd time is not a time', async () => {
    const odd = [null, 5, [], { type: 'user' }, { type: 'user', message: null }, said([null, 3, { type: 'text' }], 90),
      said('x', 0, { sentAtMs: 'Infinity', timestamp: 7 }), said('x', 0, { sentAtMs: true, timestamp: null }),
      { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: [null] } }]
    const file = new MemoryFile(odd.map((x) => JSON.stringify(x) + '\n').join('') + lines(said('hi', 4)))
    const scan = new PersonScan(file)
    assert.equal(await scan.last(), T0 + 4)
    file.append(odd.map((x) => JSON.stringify(x) + '\n').join('') + lines(said('hi', 6)))
    assert.equal(await scan.last(), T0 + 6)
  })
})
