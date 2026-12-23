import { assert, describe, test } from 'orca/testing'
import { decide, lastWritten, ranked } from './follow.ts'

describe('auto-follow', () => {
  const base = { on: true, reading: false, moved: false, chat: 'a', leader: 'b', kept: null, suggested: 'c' }
  test('goes to the chat you wrote to', () => assert.deepEqual(decide(base), { go: 'b' }))
  test('stays when it is already there, or nothing is known', () => {
    assert.deepEqual(decide({ ...base, leader: 'a' }), {})
    assert.deepEqual(decide({ ...base, leader: null }), {})
  })
  test('offers instead of jumping while a text is open', () => assert.deepEqual(decide({ ...base, reading: true }), { offer: 'b' }))
  test('does nothing when off', () => assert.deepEqual(decide({ ...base, on: false }), {}))
  test('a workspace change always shows one of its chats', () => {
    assert.deepEqual(decide({ ...base, moved: true }), { go: 'b' })
    assert.deepEqual(decide({ ...base, moved: true, reading: true }), { offer: 'b' })
    assert.deepEqual(decide({ ...base, moved: true, leader: null }), { go: 'c' })
    assert.deepEqual(decide({ ...base, moved: true, on: false, kept: 'd' }), { go: 'd' })
    assert.deepEqual(decide({ ...base, moved: true, on: false }), { go: 'b' })
    assert.deepEqual(decide({ ...base, moved: true, leader: null, suggested: null }), { go: null })
  })
  test('shows something when nothing is shown yet', () => {
    assert.deepEqual(decide({ ...base, on: false, chat: null }), { go: 'b' })
    assert.deepEqual(decide({ ...base, chat: null, leader: null }), { go: 'c' })
  })
})

describe('your last messages', () => {
  const at = (id: string, at: number | null) => ({ id, at, name: '', start: null })
  test('orders chats by when you last wrote there', () => {
    assert.deepEqual(ranked([at('a', 5), at('b', 9), at('c', 7)]).map((x) => x.id), ['b', 'c', 'a'])
    assert.deepEqual(ranked([at('a', null), at('b', 9)]).map((x) => x.id), ['b', 'a'])
    assert.deepEqual(ranked([]), [])
  })
  test('open chats come before earlier sessions', () => {
    const all = [at('old', 9), at('a', 5), at('b', 7), at('c', null)]
    assert.equal(lastWritten(all, ['a', 'b', 'c']), 'b')
    assert.equal(lastWritten(all, ['c']), 'old')
    assert.equal(lastWritten(all, ['c'], true), null)
    assert.equal(lastWritten(all, [], true), 'old')
    assert.equal(lastWritten([], []), null)
  })
})
