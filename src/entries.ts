// Turns one message into the rows a person reads: split, named, categorised, weighed.
import { isMail, notesOf, short } from './author.ts'
import type { Key } from './i18n/index.ts'
import type { Kind, Label } from './types.ts'

export interface Block {
  type: string
  [key: string]: unknown
}
export interface Message {
  role: string
  content: Block[]
}
type Group = 'you' | 'mail' | 'result' | 'skill' | 'summary' | 'ai' | 'other'
export interface Entry {
  kind: Kind
  label: Label
  group: Group
  /** For a result: what the tool did. */
  about?: Label
  /** What the text leaves out. */
  notes?: Label[]
  text: string
  weight: number
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const base = (path: unknown): string => str(path).split(/[\\/]/).filter(Boolean).at(-1) ?? ''
const withText = (t: Key, text: string, empty: Key): Label => (text ? { t, v: { text } } : { t: empty })
/** Enough to show, without keeping long lists. */
const few = (names: string[]): string[] => uniq(names).slice(0, 8)
const uniq = (names: string[]): string[] => [...new Set(names.filter(Boolean))]

/** Rough token weight: CJK about 1 a character, other text about 0.27. */
export function weigh(s: string): number {
  let wide = 0
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x2e80) wide++
  return wide + (s.length - wide) * 0.27 + 1
}
const IMAGE_WEIGHT = 1500

const BUILT_IN = new Set(
  'cd echo printf set export source true false if then else elif fi for while do done in case esac local return exit wait sleep read test'.split(' ')
)
const PREFIXES = new Set(['do', 'then', 'else', 'time', 'sudo', 'timeout', 'xargs', '!'])
/** The programs a command runs; shell built-ins only when there is nothing else. */
function programs(command: string): string[] {
  const code = command.split('<<')[0]!.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""').replace(/\\\n/g, ' ')
  const names = uniq(
    code.split(/&&|\|\||[;|\n&(]/).map((part) => {
      const words = part.trim().split(/\s+/)
      while (words[0] && (/^\w+=/.test(words[0]) || PREFIXES.has(words[0]) || /^\d+$/.test(words[0]))) words.shift()
      const name = base(words[0])
      return /^[A-Za-z][\w.+-]*$/.test(name) ? name : ''
    })
  )
  const real = names.filter((n) => !BUILT_IN.has(n))
  return real.length ? real : names
}

const VERBS: Record<string, Key> = {
  Bash: 'tool.run', Read: 'tool.read', Write: 'tool.write', Edit: 'tool.edit', MultiEdit: 'tool.edit', NotebookEdit: 'tool.edit',
  Grep: 'tool.grep', Glob: 'tool.glob', Agent: 'tool.agent', Task: 'tool.agent', Skill: 'tool.skill',
  WebSearch: 'tool.search', WebFetch: 'tool.fetch', TodoWrite: 'tool.todo', TaskCreate: 'tool.todo', TaskUpdate: 'tool.todo',
  ToolSearch: 'tool.load', AskUserQuestion: 'tool.ask', BashOutput: 'tool.output', TaskOutput: 'tool.output'
}
/** Names a tool call by what it did. */
export function toolLabel(name: string, input: unknown): Label {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  if (mcp) return { t: 'about', v: { what: mcp[1]!, names: [mcp[2]!] } }
  const verb = Object.hasOwn(VERBS, name) ? VERBS[name] : undefined
  const names =
    name === 'Bash' ? few([programs(str(i.command)), [short(str(i.description), 30)]].find((n) => n.some(Boolean)) ?? [])
    : [name === 'ToolSearch' ? short(str(i.query).replace(/^select:/, ''), 30)
      : short(base(i.file_path ?? i.notebook_path) || str(i.skill) || str(i.pattern) || str(i.query) || str(i.url) || str(i.description), 30)].filter(Boolean)
  if (names.length) return { t: 'about', v: { what: verb ? { t: verb } : name, names } }
  return verb ? { t: verb } : { t: 'plain', v: { text: name } }
}

type Rule = [RegExp, Key | ((section: string) => Label), Kind?, Group?]
const HOOK = /^[A-Z]\w+(?::[\w-]+)? hook success/
const RULES: Rule[] = [
  [/^SessionStart hook additional context/, (s) => ({ t: /superpowers/.test(s.slice(0, 400)) ? 'entry.hookSuperpowers' : 'entry.hookStart' })],
  [/^UserPromptSubmit hook/, 'entry.hookPrompt'],
  [/^[A-Z]\w+(?::[\w-]+)? hook additional context/, (s) => ({ t: 'entry.hookContext', v: { text: short(s.split(/[ :]/)[0]!) } })],
  [/^The user sent a new message while/, (s) => ({ t: isMail(s) ? 'entry.midMail' : 'entry.midYou' }), 'chat', 'mail'],
  [/^\[SYSTEM NOTIFICATION/, 'entry.background'],
  [/^The following (deferred )?tools (are now|just became) available/, 'entry.toolNames'],
  [/^(Available agent types|New agent types|The following agent types)/, 'entry.agents'],
  [/^# MCP Server Instructions/, 'entry.mcp'],
  [/^The following MCP servers/, 'entry.mcpState'],
  [/^The following skills are/, 'entry.skills'],
  [/^# Environment update/, 'entry.environmentUpdate'],
  [/^# Environment\b/, 'entry.environment'],
  [/^You are powered by the model/, 'entry.model'],
  [/^(## Auto mode rules|While auto mode is active)/, 'entry.autoMode'],
  [/^(Today's date is|The date has changed)/, 'entry.date'],
  [/^One of your commands was slow/, 'entry.slow'],
  [/^The user hasn't heard from you/, 'entry.quiet'],
  [/^Codebase and user instructions/, 'entry.claudeMd'],
  [/^As you answer the user's questions/, 'entry.account'],
  [/^Attribution for git commits/, 'entry.attribution'],
  [/^Auto-memory is shown below/, 'entry.memory'],
  [/^Instruction files were re-re/, 'entry.instructions'],
  [/^<tools-used-before-summary>/, 'entry.toolsBefore'],
  [/^Note: .*(modified|changed|edited)/, 'entry.fileChanged']
]
const inner = (s: string): string => s.replace(/^\s*<system-reminder[^>]*>\s*/, '')

/** Names a stretch of text that Claude Code, not a person, put in. */
function named(section: string): { label: Label; kind: Kind; group: Group } {
  const s = inner(section).trimStart()
  for (const [test, label, kind = 'start', group = 'other'] of RULES)
    if (test.test(s)) return { label: typeof label === 'string' ? { t: label } : label(s), kind, group }
  return { label: withText('entry.system', short(s.split('\n')[0]!, 28), 'entry.systemEmpty'), kind: 'start', group: 'other' }
}
function hookName(section: string): string | Label {
  const s = inner(section).slice(0, 800)
  const bin = /\bbin: \S*?([\w.-]+)\s*$/m.exec(s)
  if (bin) return bin[1]!
  if (/=== (REMEMBER|HANDOFF|MEMORY)|remember/i.test(s)) return 'Remember'
  if (/persisted-output/.test(s)) return { t: 'hook.longOutput' }
  return short(s.replace(/^[^\n]*?hook success:?\s*/, ''), 16)
}

/** Cuts joined system text at the headings Claude Code uses; the pieces add up to the whole. */
function sections(text: string): string[] {
  const cuts = [0]
  for (const m of text.matchAll(/\n\n(?=[A-Z#[<])/g)) {
    const at = m.index! + 2
    const s = inner(text.slice(at, at + 300))
    if (HOOK.test(s) || RULES.some(([test]) => test.test(s))) cuts.push(at)
  }
  return cuts.map((at, i) => text.slice(at, cuts[i + 1])).filter((s) => s.trim())
}
function systemText(text: string): Entry[] {
  const out: Entry[] = []
  let hooks: string[] = []
  const flush = () => {
    if (!hooks.length) return
    const names = hooks.map(hookName)
    const text = hooks.join('')
    const label: Label = { t: 'entry.hooks', v: { n: hooks.length, names: [...uniq(names.filter((x): x is string => typeof x === 'string')), ...names.filter((x) => typeof x !== 'string').slice(0, 1)] } }
    out.push({ kind: 'start', group: 'other', label, text, weight: weigh(text) })
    hooks = []
  }
  for (const s of sections(text)) {
    const plain = inner(s).trimStart()
    if (HOOK.test(plain) && !/^UserPromptSubmit/.test(plain)) {
      hooks.push(s)
      continue
    }
    flush()
    out.push({ ...named(s), text: s, weight: weigh(s) })
  }
  flush()
  return out
}

/** A user text block: what Orca or Claude Code put in front, then what somebody wrote. */
function userText(text: string): Entry[] {
  const entry = (label: Label, kind: Kind, group: Group, t = text): Entry => ({ label, kind, group, text: t, weight: weigh(t) })
  const s = text.trimStart()
  if (/^<system-reminder\b/.test(s)) return [{ ...named(s), text, weight: weigh(text) }]
  if (isMail(text)) {
    // Notes can stand in front of the mail without a blank line between.
    const at = Math.max(0, text.search(/^──── From: /m))
    const mail = text.slice(at)
    const label = withText('entry.mail', short(/^Subject: (.*)$/m.exec(mail.slice(0, 1000))?.[1] ?? '', 28), 'entry.mailPlain')
    const front = text.slice(0, at)
    return [...(front.trim() ? [entry({ t: 'entry.notes' }, 'start', 'other', front)] : []), entry(label, 'res', 'mail', mail)]
  }
  if (s.startsWith('Base directory for this skill'))
    return [entry({ t: 'entry.skill', v: { text: short(base(s.slice(0, 600).split('\n')[0]!.split(': ')[1])) || '?' } }, 'res', 'skill')]
  if (s.startsWith('This session is being continued from a previous')) return [entry({ t: 'entry.summary' }, 'chat', 'summary')]
  if (s.startsWith('Another Claude session sent')) return [entry({ t: 'entry.peer' }, 'res', 'mail')]
  if (s.startsWith('You are working inside Orca')) {
    const task = /^=== TASK ===\s*/m.exec(s)
    return [entry({ t: 'entry.task', v: { text: short(task ? s.slice(task.index + task[0].length) : s, 28) } }, 'chat', 'you')]
  }
  if (/^<command-name>/.test(s)) return [entry({ t: 'entry.command', v: { text: short(/<command-name>(.*?)<\/command-name>/.exec(s)?.[1] ?? '', 28) } }, 'chat', 'you')]
  if (/^<(local-command|command-)/.test(s)) return [entry({ t: 'entry.output' }, 'res', 'other')]
  if (s.startsWith('<task-notification>') || s.startsWith('[SYSTEM NOTIFICATION')) return [entry({ t: 'entry.background' }, 'start', 'other')]
  if (/^\[Image: (original|source)/.test(s)) return [entry({ t: 'entry.imageInfo' }, 'res', 'other')]
  if (s.startsWith('[Request interrupted')) return [entry({ t: 'entry.interrupted' }, 'chat', 'other')]
  if (s.startsWith('[Your previous response had no visible')) return [entry({ t: 'entry.system', v: { text: short(s, 28) } }, 'start', 'other')]
  if (s === 'Tool loaded.') return [entry({ t: 'entry.toolReady' }, 'start', 'other')]
  const { notes, rest, sure } = notesOf(text)
  if (!sure) return [entry({ t: 'entry.notesAndMore' }, 'start', 'other')]
  if (notes) {
    const front = entry({ t: 'entry.notes' }, 'start', 'other', notes)
    if (!rest.trim()) return [front]
    if (notes.includes('[Orca sent this automation run')) return [front, entry({ t: 'entry.automation', v: { text: short(rest) } }, 'chat', 'mail', rest)]
    return [front, ...userText(rest)]
  }
  if (/^(Look around: find what is waiting|Your owner answered your question)/.test(s)) return [entry({ t: 'entry.orcaPrompt', v: { text: short(s) } }, 'chat', 'mail')]
  return [entry(withText('entry.you', short(s), 'entry.youEmpty'), 'chat', 'you')]
}

const pretty = (v: unknown): string => JSON.stringify(v, null, 2) ?? ''
function resultText(content: unknown): Pick<Entry, 'text' | 'weight' | 'notes'> {
  if (typeof content === 'string') return { text: content, weight: weigh(content) }
  let weight = 1
  let left = 0
  const texts: string[] = []
  for (const b of Array.isArray(content) ? (content as Block[]) : []) {
    if (b?.type === 'image' || b?.type === 'document') {
      weight += IMAGE_WEIGHT
      left++
      continue
    }
    const s = b?.type === 'text' ? str(b.text) : pretty(b)
    weight += weigh(s)
    texts.push(s)
  }
  return { text: texts.join('\n'), weight, ...(left ? { notes: [{ t: 'note.left', v: { n: left } }] } : {}) }
}

const CHANGES: Record<string, Key> = { tool_addition: 'entry.toolsAdded', tool_removal: 'entry.toolsRemoved' }

/** The same message always gives the same rows, so a row can be found again by its index. */
export function split(message: Message, toolName: (id: string) => Label | undefined): Entry[] {
  const out: Entry[] = []
  for (let i = 0; i < message.content.length; i++) {
    const b = message.content[i]!
    if (b.type === 'text') {
      const text = str(b.text)
      if (message.role === 'assistant') out.push({ kind: 'chat', group: 'ai', label: withText('entry.reply', short(text), 'entry.replyEmpty'), text, weight: weigh(text) })
      else out.push(...(message.role === 'system' ? systemText(text) : userText(text)))
    } else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
      const text = str(b.thinking)
      // The signature carries the hidden thinking, so its length tracks the real size better.
      const weight = Math.max(weigh(text), (str(b.signature).length || str(b.data).length) * 0.19)
      out.push({ kind: 'chat', group: 'ai', label: { t: 'entry.thinking' }, text, weight, ...(text ? {} : { notes: [{ t: 'note.noThinking' }] }) })
    } else if (b.type === 'tool_use') {
      const text = `${str(b.name)}\n${pretty(b.input)}`
      out.push({ kind: 'chat', group: 'ai', label: { t: 'entry.call', v: { what: toolLabel(str(b.name), b.input) } }, text, weight: weigh(text) })
    } else if (b.type === 'tool_result') {
      const about = toolName(str(b.tool_use_id)) ?? { t: 'tool.unknown' }
      out.push({ kind: 'res', group: 'result', label: { t: 'entry.result', v: { what: about } }, about, ...resultText(b.content) })
    } else if (b.type === 'image' || b.type === 'document') {
      out.push({ kind: 'res', group: 'other', label: { t: b.type === 'image' ? 'entry.image' : 'entry.document' }, ...resultText([b]) })
    } else if (Object.hasOwn(CHANGES, b.type)) {
      const run = [b]
      while (message.content[i + 1]?.type === b.type) run.push(message.content[++i]!)
      const names = few(run.map((x) => {
        const t = x.tool as { name?: unknown; definition?: { name?: unknown } } | undefined
        return short(str(t?.name) || str(t?.definition?.name) || str(x.name) || str(x.tool_name) || '?', 24)
      }))
      const text = run.map(pretty).join('\n\n')
      out.push({ kind: 'start', group: 'other', label: { t: CHANGES[b.type]!, v: { n: run.length, names } }, text, weight: weigh(text) })
    } else {
      const text = pretty(b)
      out.push({ kind: 'start', group: 'other', label: { t: 'entry.other', v: { text: short(b.type, 24) } }, text, weight: weigh(text) })
    }
  }
  return out
}

/** What a step is about: your words, then mail, then what the tools did. */
export function stepTitle(entries: readonly Pick<Entry, 'label' | 'group' | 'about'>[]): Label {
  const first = (g: Group) => entries.find((e) => e.group === g)?.label
  const told = first('you') ?? first('mail')
  if (told) return told
  const did = new Map<string, { label: Label; names: string[] }>()
  for (const { about } of entries) {
    if (!about) continue
    const what = about.t === 'about' ? about.v!.what! : about
    const key = JSON.stringify(what)
    const all = did.get(key) ?? did.set(key, { label: typeof what === 'string' ? { t: 'plain', v: { text: what } } : (what as Label), names: [] }).get(key)!
    if (about.t === 'about') all.names.push(...(about.v!.names as string[]))
  }
  if (did.size) {
    const parts = [...did.values()].slice(0, 3).map(({ label, names }): Label => (names.length ? { t: 'about', v: { what: label, names: few(names) } } : label))
    return parts.length === 1 ? parts[0]! : { t: 'all', v: { parts } }
  }
  return first('skill') ?? first('summary') ?? first('ai') ?? entries[0]?.label ?? { t: 'step.nothing' }
}
