import { assert, describe, test } from 'orca/testing'
import { MemoryFile } from './fixture.ts'
import { NameScan, shorten, withPrefix, workspaceName } from './names.ts'

const row = (r: object) => JSON.stringify(r) + '\n'
const title = (customTitle: string) => row({ type: 'custom-title', customTitle, sessionId: 's' })
const say = (text: string) => row({ type: 'user', turnOrigin: 'sdk', message: { role: 'user', content: [{ type: 'text', text }] } })
const reply = (kb: number) => row({ type: 'assistant', message: { content: 'x'.repeat(kb * 1024) } })
const MAIL = '──── From: W (w) (worker_done) ────\nSubject: Done\n\nall good'

describe('shortening a first message', () => {
  test('leaves 48 characters or fewer alone, on one line', () => {
    assert.equal(shorten('  幫我\n\n改個掣 '), '幫我 改個掣')
    assert.equal(shorten('a'.repeat(48)), 'a'.repeat(48))
    assert.equal(shorten(''), '')
  })
  test('cuts at the last space, unless that loses more than half', () => {
    assert.equal(shorten('please have a look at my own little website, and tell me'), 'please have a look at my own little website,…')
    assert.equal(shorten('字'.repeat(23) + ' ' + '字'.repeat(40)), '字'.repeat(23) + ' ' + '字'.repeat(24) + '…')
    assert.equal(shorten('字'.repeat(24) + ' ' + '字'.repeat(40)), '字'.repeat(24) + '…')
    assert.equal(shorten('a'.repeat(47) + ' bcd'), 'a'.repeat(47) + '…')
  })
  test('never cuts an emoji in two', () => assert.equal(shorten('a'.repeat(47) + '😀😀'), 'a'.repeat(47) + '…'))
})

describe('the name of a chat', () => {
  const name = async (s: string) => (await new NameScan(new MemoryFile(s)).read()).name
  test('is the last title given to it', async () => {
    assert.equal(await name(title('舊名') + say('hi') + title('Home')), 'Home')
  })
  test('is the first message when it was never named, never the title Claude made up', async () => {
    assert.equal(await name(say(MAIL) + say('第一句') + row({ type: 'ai-title', aiTitle: 'Made up' }) + say('第二句')), '第一句')
  })
  test('is empty when there is neither', async () => assert.equal(await name(say(MAIL) + reply(1)), ''))
  test('is not taken from text that only looks like a title', async () => {
    const fake = row({ type: 'assistant', toolUseResult: { type: 'custom-title', customTitle: 'Fake' }, message: { content: title('Fake') } })
    assert.equal(await name(title('Real') + say('hi') + fake), 'Real')
    assert.equal(await name(say('hi') + fake), 'hi')
  })
  test('is found far from the end, also where two reads meet', async () => {
    for (const gap of [3000, 1023, 1024]) for (let shift = 0; shift < 90; shift += 7)
      assert.equal(await name(reply(10) + title('Home') + 'y'.repeat(shift) + '\n' + reply(gap)), 'Home', `${gap} ${shift}`)
  })
  test('a first message far into the log is found too', async () => {
    assert.equal(await name(reply(2500) + say('遲來嘅第一句')), '遲來嘅第一句')
  })
  test('changes with a rename, reading only what is new', async () => {
    const file = new MemoryFile(say('第一句') + reply(3000))
    const scan = new NameScan(file)
    assert.equal((await scan.read()).name, '第一句')
    file.read = 0
    const next = say('second') + title('新名')
    file.append(next.slice(0, -9))
    assert.equal((await scan.read()).name, '第一句')
    file.append(next.slice(-9))
    assert.equal((await scan.read()).name, '新名')
    assert.ok(file.read < 2000, String(file.read))
    file.append(title(''))
    assert.equal((await scan.read()).name, '第一句')
  })
  test('a named chat is read only near its end', async () => {
    const file = new MemoryFile(say('hi') + reply(4000) + title('Home') + reply(30))
    assert.equal((await new NameScan(file).read()).name, 'Home')
    assert.ok(file.read < 1_600_000, String(file.read))
  })
  test('odd records do not hide the name', async () => {
    const odd = [null, 5, { type: 'user' }, { type: 'user', message: { content: [null, 'x', { type: 'text' }] } }, { type: 'assistant', message: { content: [null] } },
      { type: 'user', message: { content: [{ type: 'text', text: { a: 1 } }] } }, { type: 'custom-title', customTitle: null }].map((r) => JSON.stringify(r) + '\n').join('')
    assert.equal(await name(odd + say('hi') + odd), 'hi')
    assert.equal(await name(title('Home') + odd), 'Home')
  })
  test('starts again on a new file', async () => {
    const file = new MemoryFile(title('A'))
    const scan = new NameScan(file)
    await scan.read()
    file.id = 'b'
    file.bytes = Buffer.from(say('b'))
    assert.equal((await scan.read()).name, 'b')
  })
})

describe('how a session begins', () => {
  const start = async (s: string) => (await new NameScan(new MemoryFile(s)).read()).start
  const notes = '[Your SOUL.md was updated; x.]\n\n# Me\n\nhello'
  const ai = (text: string) => row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  test('with the first words of the person, whatever came before, and named or not', async () => {
    const said = { t: 'entry.you', v: { text: '第一句' } }
    assert.deepEqual(await start(title('Home') + say(MAIL) + ai('ok') + say('第一句') + say('第二句')), said)
    assert.deepEqual(await start(say('第一句')), said)
  })
  test('else with the first other content', async () => {
    assert.deepEqual(await start(title('Home') + say(notes) + ai('早晨') + say(MAIL) + ai('ok')), { t: 'entry.mail', v: { text: 'Done' } })
    assert.deepEqual(await start(say(notes) + ai('早晨')), { t: 'entry.reply', v: { text: '早晨' } })
    assert.deepEqual(await start(say(notes)), { t: 'entry.notesAndMore' })
    assert.equal(await start(title('Home')), null)
  })
  test('and is updated once the person writes', async () => {
    const file = new MemoryFile(say(MAIL))
    const scan = new NameScan(file)
    assert.equal((await scan.read()).start?.t, 'entry.mail')
    file.append(say('第一句'))
    assert.equal((await scan.read()).start?.t, 'entry.you')
  })
})

describe('the workspace in front of a name', () => {
  test('is the bot, or the project and the workspace', () => {
    assert.equal(workspaceName('Gardener', null), 'Gardener')
    assert.equal(workspaceName('main', 'shop'), 'shop/main')
    assert.equal(workspaceName('shop-redesign', 'shop'), 'shop-redesign')
    assert.equal(workspaceName('Shop', 'shop'), 'Shop')
  })
  test('is not repeated', () => {
    assert.equal(withPrefix('Gardener', 'Home'), 'Gardener - ')
    assert.equal(withPrefix('Gardener', 'gardener - Home'), '')
    assert.equal(withPrefix('Gardener', 'Gardener'), '')
    assert.equal(withPrefix('Garden', 'Gardener plan'), 'Garden - ')
    assert.equal(withPrefix('', 'Home'), '')
  })
})
