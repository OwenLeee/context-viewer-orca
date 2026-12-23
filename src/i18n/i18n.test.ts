import { assert, describe, test } from 'orca/testing'
import { languageOf, languages, translator } from './index.ts'
import { readFile } from 'node:fs/promises'

describe('languages', () => {
  const holes = (s: string) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort()
  test('every language has the same keys, the same blanks and no empty text', () => {
    const first = languages['zh-HK'].messages as Record<string, string>
    for (const [name, { messages }] of Object.entries(languages)) {
      const all = messages as Record<string, string>
      assert.deepEqual(Object.keys(all).sort(), Object.keys(first).sort(), name)
      for (const k of Object.keys(first)) {
        assert.deepEqual(holes(all[k]!), holes(first[k]!), `${name} ${k}`)
        assert.ok(all[k], `${name} ${k}`)
      }
    }
  })
  test('auto follows Orca: any Chinese is Chinese, the rest English', () => {
    for (const l of ['zh-HK', 'zh-CN', 'zh', 'ZH-tw']) assert.equal(languageOf('auto', l), 'zh-HK')
    for (const l of ['en', 'ja-JP', '', undefined]) assert.equal(languageOf('auto', l), 'en')
    assert.equal(languageOf('en', 'zh-HK'), 'en')
    assert.equal(languageOf('nonsense', 'zh-HK'), 'zh-HK')
  })
  test('fills in blanks, lists, plurals and nested labels', () => {
    const en = translator('en'), zh = translator('zh-HK')
    const label = { t: 'entry.result', v: { what: { t: 'about', v: { what: { t: 'tool.run' }, names: ['git', 'ls', 'cat', 'sed'] } } } } as const
    assert.equal(en.label(label), 'Result: Run command: git, ls, cat…')
    assert.equal(zh.label(label), '結果：執行指令：git、ls、cat…')
    assert.equal(en.t('more', { n: 1 }), '↓ 1 new step')
    assert.equal(en.t('more', { n: 1200 }), '↓ 1,200 new steps')
  })
  test('text from the session is never treated as a template', () => {
    assert.equal(translator('en').label({ t: 'entry.you', v: { text: '{n} $& {what}' } }), 'You: {n} $& {what}')
  })
})

test('the settings in the manifest offer the same languages and defaults as the panel', async () => {
  interface Setting { key: string; default: unknown; enum?: string[]; enumLabels?: string[] }
  const { contributes, capabilities }: { contributes: { settings: Setting[] }; capabilities: { kind: string }[] } =
    JSON.parse(await readFile(new URL('../../orca-plugin.json', import.meta.url), 'utf8'))
  const setting = (key: string) => contributes.settings.find((s) => s.key === key)!
  assert.deepEqual(setting('language').enum, ['auto', ...Object.keys(languages)])
  assert.deepEqual(setting('language').enumLabels!.slice(1), Object.values(languages).map((l) => l.name))
  assert.equal(setting('language').default, 'auto')
  assert.equal(setting('autoFollow').default, true)
  assert.deepEqual(capabilities.map((c) => c.kind), ['workspace:read', 'agent:read', 'history:read', 'settings:own'])
})
