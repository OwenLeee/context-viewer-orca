import { assert, describe, test } from 'orca/testing'
import { Fixture, MemoryFile, assistant, call, hashOf, result, text, twoSteps, user } from './fixture.ts'
import { SessionLog } from './log.ts'

const open = async (content: string) => {
  const file = new MemoryFile(content)
  const log = new SessionLog(file)
  await log.refresh()
  return { file, log }
}

describe('steps', () => {
  test('gives exact totals and what each step added', async () => {
    const { log } = await open(twoSteps().toString())
    const { steps } = log.steps(0)
    assert.deepEqual(steps.map((s) => [s.n, s.total, s.added]), [[1, 1000, 1000], [2, 1200, 200]])
  })

  test('a request without usage has no total, and the next step counts from the last known one', async () => {
    const a = user(text('a')), b = user(text('b')), c = user(text('c'))
    const f = new Fixture().shape('s1')
      .blob(a).request('r1', 0, [a]).assistant('m1', 'r1', 100, text('1'))
      .blob(b).request('r2', 1, [b])
      .blob(c).request('r3', 2, [c]).assistant('m3', 'r3', 160, text('3'))
    const { log } = await open(f.toString())
    const { steps } = log.steps(0)
    assert.deepEqual(steps.map((s) => [s.total, s.added, s.from]), [[100, 100, 0], [null, null, 0], [160, 60, 1]])
  })

  test('a log with replies but no request records is unsupported; an empty one is not', async () => {
    const plain = await open(new Fixture().user(text('hi')).assistant('m1', 'r1', 9, text('yo')).toString())
    assert.equal(plain.log.steps(0).status, 'unsupported')
    const empty = await open(new Fixture().user(text('hi')).toString())
    assert.equal(empty.log.steps(0).status, 'empty')
  })

  test('a repeated record is counted once', async () => {
    const f = twoSteps()
    f.lines.splice(5, 0, f.lines[4]!) // the same assistant record again
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[1]!.missing, 0)
  })
})

describe('matching', () => {
  test('rebuilds messages that have no blob, and returns their exact text', async () => {
    const { log } = await open(twoSteps().toString())
    const { items } = log.entries(1)
    assert.deepEqual(items.map((i) => i.kind), ['chat', 'chat', 'res'])
    const got = await Promise.all(items.map((i) => log.text(i.ref)))
    assert.equal(got[0], '好，我讀。')
    assert.match(got[1]!, /notes\.txt/)
    assert.equal(got[2], '筆記內容')
  })

  test('tries tool results in call order when they finished out of order', async () => {
    const ask = user(text('q'))
    const reply = [call('t1', 'Read', { file_path: 'a' }), call('t2', 'Read', { file_path: 'b' })]
    const f = new Fixture().shape('s1').blob(ask).request('r1', 0, [ask])
      .assistant('m1', 'r1', 50, ...reply).user(result('t2', 'B')).user(result('t1', 'A'))
      .request('r2', 1, [assistant(...reply), user(result('t1', 'A'), result('t2', 'B'))])
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[1]!.missing, 0)
  })

  test('joins user records with user-role attachments', async () => {
    const ask = user(text('<system-reminder>\nnote\n</system-reminder>'), text('q'))
    const f = new Fixture().shape('s1')
      .attachment('user', '<system-reminder>\nnote\n</system-reminder>').user(text('q')).request('r1', 0, [ask])
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[0]!.missing, 0)
  })

  test('nearly the same text is not a match', async () => {
    const f = new Fixture().shape('s1').user(text('hello')).request('r1', 0, [user(text('hello!'))])
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[0]!.missing, 1)
    const lost = log.entries(0).items.find((i) => i.missing)!
    assert.deepEqual(lost.label, { t: 'entry.missing' })
    assert.equal(await log.text(lost.ref), null)
  })

  test('a blob whose text does not fit its hash is refused', async () => {
    const real = user(text('real'))
    const f = new Fixture().shape('s1').blob(real).request('r1', 0, [real])
    f.lines[1] = f.lines[1]!.replace('"text":"real"', '"text":"fake"')
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[0]!.missing, 1)
  })

  test('a blob stored as a plain string is hashed as one text block', async () => {
    const m = user(text('plain'))
    const f = new Fixture().shape('s1').blob(m).request('r1', 0, [m])
    f.lines[1] = f.lines[1]!.replace(/"content":\[.*?\]/, '"content":"plain"')
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[0]!.missing, 0)
  })

  test('finds a message far back in the log', async () => {
    const f = new Fixture().shape('s1').user(text('old'))
    for (let i = 0; i < 12; i++) f.assistant(`m${i}`, `x${i}`, 10, text(`a${i}`)).user(text(`u${i}`))
    f.request('r1', 0, [user(text('old'))])
    const { log } = await open(f.toString())
    assert.equal(log.steps(0).steps[0]!.missing, 0)
    assert.equal(await log.text(log.entries(0).items.at(-1)!.ref), 'old')
  })
})

describe('incremental read', () => {
  test('reads only the new bytes and reports only changed steps', async () => {
    const whole = twoSteps()
    const first = whole.lines.slice(0, 5).map((l) => l + '\n').join('')
    const { file, log } = await open(first)
    const before = log.steps(0)
    assert.equal(before.steps.length, 1)
    file.read = 0
    const rest = whole.toString().slice(first.length)
    file.append(rest)
    await log.refresh()
    assert.equal(file.read, Buffer.byteLength(rest))
    const after = log.steps(before.rev)
    assert.ok(after.steps.some((s) => s.n === 2 && s.total === 1200))
    assert.equal(log.steps(after.rev).steps.length, 0)
  })

  test('gives the same answer wherever the file was cut', async () => {
    const all = Buffer.from(twoSteps().toString())
    const want = (await open(all.toString())).log
    for (let cut = 1; cut < all.length; cut += 37) {
      const file = new MemoryFile()
      const log = new SessionLog(file)
      file.append(all.subarray(0, cut))
      await log.refresh()
      file.append(all.subarray(cut))
      await log.refresh()
      const strip = (l: SessionLog) => l.steps(0).steps.map(({ rev: _, ...s }) => s)
      assert.deepEqual(strip(log), strip(want), `cut at ${cut}`)
    }
  })

  test('holds back an unfinished last line', async () => {
    const all = twoSteps().toString()
    const { file, log } = await open(all.slice(0, -10))
    assert.equal(log.steps(0).steps[1]!.total, null)
    file.append(all.slice(-10))
    await log.refresh()
    assert.equal(log.steps(0).steps[1]!.total, 1200)
  })

  test('starts again when the file is replaced or shorter', async () => {
    const { file, log } = await open(twoSteps().toString())
    const { epoch } = log.steps(0)
    file.bytes = Buffer.from(twoSteps().lines.slice(0, 5).join('\n') + '\n')
    await log.refresh()
    assert.notEqual(log.steps(0).epoch, epoch)
    assert.equal(log.steps(0).steps.length, 1)
  })

  test('two refreshes at once do not read a line twice', async () => {
    const log = new SessionLog(new MemoryFile(twoSteps().toString()))
    await Promise.all([log.refresh(), log.refresh()])
    assert.equal(log.steps(0).steps.length, 2)
  })
})

describe('compaction', () => {
  const build = () => {
    const a = user(text('long talk')), b = user(text('summary')), c = user(text('next'))
    return new Fixture().shape('s1')
      .blob(a).request('r1', 0, [a]).assistant('m1', 'r1', 300_000, text('ok')).compact()
      .blob(b).request('r2', 0, [b]).assistant('m2', 'r2', 70_000, text('ok'))
      .blob(c).request('r3', 1, [c]).assistant('m3', 'r3', 70_500, text('ok'))
  }

  test('puts the divider at the marker, sized by the requests either side', async () => {
    const { log } = await open(build().toString())
    const { compactions, steps } = log.steps(0)
    assert.deepEqual(compactions, [{ at: 1, before: 300_000, after: 70_000 }])
    assert.equal(steps[1]!.added, -230_000)
  })

  test('drops the old messages from the category bar', async () => {
    const { log } = await open(build().toString())
    const { cats } = log.entries(1)
    const sum = Object.values(cats).reduce((x, y) => x + y, 0)
    assert.ok(Math.abs(sum - 70_000) < 10, String(sum))
    assert.equal(log.entries(2).items.length, 1)
  })

  test('a marker at the end of the log waits for its next step', async () => {
    const lines = build().lines.slice(0, 5)
    const { log } = await open(lines.join('\n') + '\n')
    assert.deepEqual(log.steps(0).compactions, [{ at: 1, before: 300_000, after: null }])
  })
})

test('estimates of the added entries sum to the exact added total', async () => {
  const { log } = await open(twoSteps().toString())
  const sum = log.entries(1).items.reduce((n, i) => n + (i.tokens ?? 0), 0)
  assert.ok(Math.abs(sum - 200) <= 2, String(sum))
})

describe('damaged records', () => {
  /** Two good steps, then one odd record, then a third good step. */
  const around = (odd: object) => {
    const next = user(text('after'))
    return { before: twoSteps(), odd: JSON.stringify(odd) + '\n', rest: new Fixture().blob(next).request('r3', 3, [assistant(text('讀完。')), next]).assistant('m3', 'r3', 1300, text('ok')).toString().replaceAll('"uuid":"u', '"uuid":"v') }
  }
  const ODD: Record<string, object> = {
    'user content [null]': { type: 'user', uuid: 'o1', message: { role: 'user', content: [null] } },
    'user content of plain values': { type: 'user', uuid: 'o1', message: { role: 'user', content: ['x', 3, {}] } },
    'user message that is text': { type: 'user', uuid: 'o1', message: 'x' },
    'assistant content [null]': { type: 'assistant', uuid: 'o1', message: { id: 'm2', role: 'assistant', content: [null] } },
    'assistant message without an id': { type: 'assistant', uuid: 'o1', message: { content: [null, { type: 'tool_use', id: 't9', name: null, input: null }] } },
    'attachment with null': { type: 'attachment', uuid: 'o1', rendered: [null, { content: [null] }, { content: ['x'] }] },
    'tools that are no list': { type: 'api-request-shape', shapeHash: 's9', shape: { system: [text('x')], tools: { a: 1 } } },
    'a null tool': { type: 'api-request-shape', shapeHash: 's9', shape: { system: [text('x')], tools: [null] } },
    'a null system block': { type: 'api-request-shape', shapeHash: 's9', shape: { system: [null], tools: [] } },
    'a blob with null content': { type: 'api-request-blob', hash: hashOf(user(null)), message: user(null) },
    'a blob with a nameless block': { type: 'api-request-blob', hash: hashOf(user({ a: 1 })), message: user({ a: 1 }) },
    'a blob that is a list': { type: 'api-request-blob', hash: 5, message: [null] },
    'null in a tool result': { type: 'user', uuid: 'o1', message: { role: 'user', content: [result('t1', [null])] } },
    'a compaction marker with odd fields': { type: 'system', subtype: null, compactMetadata: 3 }
  }
  for (const [name, record] of Object.entries(ODD))
    test(`${name}: the steps around it stay right`, async () => {
      const { before, odd, rest } = around(record)
      const { file, log } = await open(before.toString())
      file.append(odd)
      await log.refresh()
      file.append(rest)
      await log.refresh()
      const { steps } = log.steps(0)
      assert.deepEqual(steps.map((s) => [s.total, s.missing]), [[1000, 0], [1200, 0], [1300, 0]])
      assert.equal(await log.text(log.entries(2).items.at(-1)!.ref), 'after')
      // The same from the start.
      const whole = await open(before.toString() + odd + rest)
      assert.deepEqual(whole.log.steps(0).steps.map((s) => [s.total, s.missing]), [[1000, 0], [1200, 0], [1300, 0]])
    })

  test('a wanted message with an odd block is shown as not found', async () => {
    for (const odd of [null, 'x', {}, { type: 5 }]) {
      const m = user(odd)
      const { log } = await open(new Fixture().shape('s1').user(odd).blob(m).request('r1', 0, [m]).assistant('m1', 'r1', 50, text('ok')).toString())
      assert.equal(log.steps(0).steps[0]!.missing, 1)
      assert.ok(log.entries(0).items.at(-1)!.missing)
    }
  })

  test('a stored message without a list of blocks is not shown as an empty one', async () => {
    for (const content of [null, 5, { a: 1 }]) {
      const m = { role: 'user', content }
      const { log } = await open(new Fixture().shape('s1').blob(m).request('r1', 0, [m]).toString())
      assert.equal(log.steps(0).steps[0]!.missing, 1)
    }
  })

  test('an odd part inside a tool result is shown as it is', async () => {
    const m = user(result('t1', [null, text('fine')]))
    const { log } = await open(new Fixture().shape('s1').user(...m.content).request('r1', 0, [m]).toString())
    assert.equal(await log.text(log.entries(0).items.at(-1)!.ref), 'null\nfine')
  })

  test('tool definitions that cannot be read are named as missing, and no sizes are guessed', async () => {
    const f = twoSteps()
    f.lines[0] = JSON.stringify({ type: 'api-request-shape', shapeHash: 's1', shape: { system: [text('x')], tools: 'x' } })
    const { log } = await open(f.toString())
    const { items, cats } = log.entries(0)
    assert.deepEqual(items.map((i) => [!!i.missing, i.tokens]), [[true, null], [false, null]])
    assert.deepEqual(Object.values(cats), [0, 0, 0, 0, 0])
    assert.equal(log.steps(0).steps[0]!.total, 1000)
  })

  test('an unreadable request is a step of its own, and later steps do not pass off other messages as theirs', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((t) => user(text(t))) as [ReturnType<typeof user>, ReturnType<typeof user>, ReturnType<typeof user>]
    for (const bad of [{ keep: 1, tail: null }, { keep: 1, tail: [null] }, { keep: 'x', tail: [] }, { keep: -1, tail: [] }, { keep: 1.5, tail: [] }, { keep: 4e9, tail: [] }]) {
      const f = new Fixture().shape('s1').blob(a).blob(b).blob(c)
        .request('r1', 0, [a]).assistant('m1', 'r1', 100, text('1'))
        .add({ type: 'api-request', id: 'r2', shapeHash: 's1', ...bad }).assistant('m2', 'r2', 150, text('2'))
        .request('r3', 3, [c]).assistant('m3', 'r3', 170, text('3'))
      const { log } = await open(f.toString())
      const { steps } = log.steps(0)
      assert.deepEqual(steps.map((s) => s.total), [100, 150, 170])
      assert.equal(steps[1]!.missing, 1)
      assert.ok(steps[2]!.missing >= 1)
      const last = log.entries(2).items
      assert.ok(last[0]!.missing)
      assert.equal(await log.text(last[0]!.ref), null)
      assert.equal(await log.text(last.at(-1)!.ref), 'c')
    }
  })

  test('a usage that is no number gives no total', async () => {
    const a = user(text('a'))
    for (const usage of [{ input_tokens: '5', cache_read_input_tokens: 2 }, { input_tokens: {} }, { input_tokens: -4, cache_read_input_tokens: 9 }, 'x']) {
      const f = new Fixture().shape('s1').blob(a).request('r1', 0, [a]).add({ type: 'assistant', uuid: 'z', requestRef: 'r1', message: { id: 'm', role: 'assistant', content: [text('x')], usage } })
      const { log } = await open(f.toString())
      assert.equal(log.steps(0).steps[0]!.total, null)
    }
  })

  test('names that JavaScript itself uses are plain names', async () => {
    const reply = assistant(call('t1', 'constructor', {}))
    const odd = user({ type: 'toString' })
    const f = new Fixture().shape('s1').blob(reply).blob(odd).request('r1', 0, [reply, odd])
    const { log } = await open(f.toString())
    const labels = log.entries(0).items.slice(-2).map((i) => i.label)
    assert.deepEqual(labels, [{ t: 'entry.call', v: { what: { t: 'plain', v: { text: 'constructor' } } } }, { t: 'entry.other', v: { text: 'toString' } }])
  })
})

describe('messages that cannot be matched', () => {
  const long = (turns: number) => {
    const f = new Fixture().shape('s1').user(text('early'))
    for (let i = 0; i < turns; i++) f.assistant(`m${i}`, `x${i}`, 10, text(`a${i}`)).user(text(`u${i}`))
    return f
  }
  const lost = (n: number) => new Fixture().request(`q${n}`, 0, [user(text(`never written ${n}`))]).toString()
  test('older turns are read again at most once, however many are missing', async () => {
    const { file, log } = await open(long(400).toString() + lost(0))
    assert.equal(log.steps(0).steps[0]!.missing, 1)
    for (let n = 1; n < 6; n++) {
      const more = lost(n)
      file.append(more)
      file.read = 0
      await log.refresh()
      assert.equal(log.steps(0).steps[n]!.missing, 1)
      assert.ok(file.read < Buffer.byteLength(more) + 2000, `refresh ${n} read ${file.read}`)
    }
  })
  test('one from far back is still found after others were not', async () => {
    const { file, log } = await open(long(60).toString() + lost(0))
    file.append(lost(1))
    await log.refresh()
    file.append(new Fixture().request('r', 0, [user(text('early')), assistant(text('a7')), user(text('u30'))]).toString())
    await log.refresh()
    const step = log.steps(0).steps[2]!
    assert.equal(step.missing, 0)
    const got = await Promise.all(log.entries(2).items.map((i) => log.text(i.ref)))
    assert.deepEqual(got.slice(-3), ['early', 'a7', 'u30'])
  })
  test('one written only after the request that names it is found', async () => {
    const { file, log } = await open(long(20).toString() + new Fixture().request('r', 0, [user(text('late'))]).toString())
    assert.equal(log.steps(0).steps[0]!.missing, 1)
    file.append(JSON.stringify({ type: 'user', uuid: 'late', message: user(text('late')) }) + '\n')
    await log.refresh()
    assert.equal(log.steps(0).steps[0]!.missing, 0)
  })
  test('a turn that grows after it was searched is searched again', async () => {
    const { file, log } = await open(long(20).toString() + lost(0))
    file.append(JSON.stringify({ type: 'assistant', uuid: 'g', message: { id: 'm2', role: 'assistant', content: [text('more')] } }) + '\n')
    await log.refresh()
    const rest = new Fixture()
    for (let i = 0; i < 6; i++) rest.assistant(`z${i}`, `z${i}`, 10, text(`z${i}`))
    file.append(rest.toString().replaceAll('"uuid":"u', '"uuid":"z') + new Fixture().request('r', 0, [assistant(text('a2'), text('more'))]).toString())
    await log.refresh()
    assert.equal(log.steps(0).steps[1]!.missing, 0)
  })
})
