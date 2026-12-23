// Interface text. To add a language: copy en.ts, translate it and list it here.
import type { Label, LabelValue } from '../types.ts'
import en from './en.ts'
import zhHK from './zh-HK.ts'

export type Key = keyof typeof zhHK
export type Messages = Record<Key, string>
export const languages = {
  'zh-HK': { name: '中文', messages: zhHK as Messages },
  en: { name: 'English', messages: en as Messages }
}
export type Language = keyof typeof languages

/** The language to show for a choice; anything unknown counts as auto. */
export function languageOf(choice: unknown, orca: string | undefined): Language {
  if (typeof choice === 'string' && Object.hasOwn(languages, choice)) return choice as Language
  return /^zh\b/i.test(orca ?? '') ? 'zh-HK' : 'en'
}

const LISTED = 3
export function translator(language: Language) {
  const { messages } = languages[language]
  const num = (n: number) => n.toLocaleString(language)
  const show = (v: LabelValue | undefined, name: string): string => {
    if (v === undefined) return ''
    if (typeof v === 'string') return v
    if (typeof v === 'number') return num(v)
    if (!Array.isArray(v)) return label(v as Label)
    const all = (v as readonly (string | Label)[]).map((x) => (typeof x === 'string' ? x : label(x)))
    const shown = name === 'parts' ? all : all.slice(0, LISTED)
    return shown.join(messages[name === 'parts' ? 'join.parts' : 'join.names']) + (shown.length < all.length ? '…' : '')
  }
  // One pass, so text put into a blank is never read as a template itself.
  const t = (key: Key, values: Record<string, LabelValue> = {}): string =>
    messages[key].replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (_, name: string, one?: string, many?: string) =>
      one === undefined ? show(values[name], name) : values[name] === 1 ? one : many!
    )
  const label = (l: Label): string => t(l.t, l.v)
  return { t, label, num, language }
}
