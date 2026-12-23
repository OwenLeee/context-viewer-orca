import { assert, describe, test } from 'orca/testing'
import { split as splitMessage, stepTitle as titleOf, toolLabel, type Block } from './entries.ts'
import { translator } from './i18n/index.ts'
import type { Label } from './types.ts'

const zh = translator('zh-HK').label
const none = () => undefined
const split = (role: string, content: Block[], names: (id: string) => Label | undefined = none) =>
  splitMessage({ role, content }, names).map((e) => ({ ...e, label: zh(e.label), notes: e.notes?.map(zh) }))
const sys = (text: string) => split('system', [{ type: 'text', text }])
const usr = (text: string) => split('user', [{ type: 'text', text }])
const tool = (name: string, input: object) => zh(toolLabel(name, input))

describe('names', () => {
  test('a command is named by its programs, not its English description', () => {
    assert.equal(tool('Bash', { command: 'cd /x && git status; python3 - <<E\nimport os\nE', description: 'Show working tree status' }), '執行指令：git、python3')
    assert.equal(tool('Bash', { command: 'cd /tmp && echo hi' }), '執行指令：cd、echo')
    assert.equal(tool('Bash', { command: '  ' }), '執行指令')
  })
  test('files, skills and MCP tools', () => {
    assert.equal(tool('Read', { file_path: '/a/b/notes.md' }), '讀檔：notes.md')
    assert.equal(tool('Skill', { skill: 'brainstorming' }), 'Skill：brainstorming')
    assert.equal(tool('mcp__demo_mail__reply', {}), 'demo_mail：reply')
    assert.equal(tool('NewTool', {}), 'NewTool')
  })
})

describe('splitting', () => {
  test('neighbouring startup hooks become one named row holding all their text', () => {
    const a = 'SessionStart:startup hook success: bin: /usr/local/bin/demo-cli\nx'
    const b = 'SessionStart:startup hook success: === REMEMBER ===\ny'
    const out = sys(`${a}\n\n${b}\n\n# Environment\nmac`)
    assert.deepEqual(out.map((e) => e.label), ['開機 Hook × 2（demo-cli、Remember）', '環境資料'])
    assert.ok(out[0]!.text.includes(a) && out[0]!.text.includes(b))
  })
  test('splitting never loses text', () => {
    const t = 'odd start\n\n# Environment\nmac\n\nThe following skills are available for use\n- a'
    assert.equal(sys(t).map((e) => e.text).join('').replace(/\s/g, ''), t.replace(/\s/g, ''))
  })
  test('unknown text is named by its first line, never blank', () => {
    assert.equal(sys('\n\nSomething new here\nmore')[0]!.label, '系統通知：Something new here')
    assert.ok(split('user', [{ type: 'mystery', a: 1 }])[0]!.label.length > 2)
  })
  test('neighbouring tool additions become one row', () => {
    const out = split('system', [{ type: 'tool_addition', tool: { name: 'A' } }, { type: 'tool_addition', tool: { definition: { name: 'B' } } }])
    assert.deepEqual(out.map((e) => e.label), ['載入工具 × 2（A、B）'])
  })
  test('images are left out of the text and noted', () => {
    const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(9000) } }
    const [e] = split('user', [{ type: 'tool_result', tool_use_id: 't', content: [img] }], () => toolLabel('Read', { file_path: 'a.png' }))
    assert.equal(e!.label, '結果：讀檔：a.png')
    assert.equal(e!.text, '')
    assert.deepEqual(e!.notes, ['有 1 個圖片或者文件喺記錄入面，呢度唔顯示。'])
    assert.ok(e!.weight > 100)
  })
  test('text is kept as written, markup included', () => {
    assert.equal(usr('<b>x</b>  ')[0]!.text, '<b>x</b>  ')
  })
})

test('a command whose program is in a variable is named by its description', () => {
  assert.equal(tool('Bash', { command: '"$ORCA" item', description: 'List items' }), '執行指令：List items')
  assert.equal(tool('Bash', { command: '"$ORCA" item' }), '執行指令')
})

describe('your words and everyone else’s', () => {
  test('Orca notes are apart from what you typed', () => {
    const t = '[Orca: your items]\n<<<\nx\n>>>\n\n幫我改個掣'
    const out = usr(t)
    assert.deepEqual(out.map((e) => e.label), ['Orca 附加資料', '你：幫我改個掣'])
    assert.equal(out.map((e) => e.text).join(''), t)
  })
  test('agent mail behind an Orca note is mail, not you', () => {
    const out = usr('[Orca: Item #1 is In progress.]\n──── From: W (w) (worker_done) ────\nSubject: Login test ready\n\nPROVEN x')
    assert.deepEqual(out.map((e) => e.label), ['Orca 附加資料', '來信：Login test ready'])
  })
  test('a system reminder with an id is system text', () => {
    assert.equal(usr("<system-reminder id=\"0001\">\nToday's date is 2026-01-01.\n</system-reminder>")[0]!.label, '日期')
    assert.equal(sys("<system-reminder id=\"0001\">\nThe user sent a new message while you were working:\n等等")[0]!.label, '你中途傳嘅訊息')
  })
  test('the note about memory files, and a nudge from Claude Code, are not you', () => {
    const got = usr('[Your memory/ topic files changed outside this chat since you last saw them. Notes to consult.]\nmemory/x.md: Topic\n\n幫手')
    assert.deepEqual(got.map((e) => e.label), ['Orca 附加資料', '你：幫手'])
    assert.ok(!usr('[Your previous response had no visible output.]')[0]!.label.startsWith('你'))
  })
  test('automations are named as such, and unclear text is not put in your mouth', () => {
    assert.match(usr('[Orca sent this automation run. No person sent a new message.]\n\n每日報告').at(-1)!.label, /^自動執行/)
    assert.equal(usr('[Your SOUL.md was updated; x.]\n\n# Bot\n\nhello')[0]!.label, 'Orca 附加資料同訊息')
  })
})

describe('step titles', () => {
  const read = (f: string) => toolLabel('Read', { file_path: f })
  const row = (group: string, label: Label, about?: Label) => ({ group, label, about }) as never
  const result = (l: Label) => row('result', { t: 'entry.result', v: { what: l } }, l)
  const title = (...rows: never[]) => zh(titleOf(rows))
  test('your message first, then mail, then what the tools did', () => {
    const git = toolLabel('Bash', { command: 'git x' })
    assert.equal(title(result(read('a')), row('you', { t: 'entry.you', v: { text: 'hi' } })), '你：hi')
    assert.equal(title(result(read('a')), result(read('b')), result(git)), '讀檔：a、b；執行指令：git')
    assert.equal(title(...['a', 'b', 'c', 'd'].map((f) => result(read(f)))), '讀檔：a、b、c…')
    assert.equal(title(), '冇新增內容')
  })
})
