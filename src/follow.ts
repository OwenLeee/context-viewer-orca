// Which chat to show. Orca does not say which chat is open, so auto-follow goes by the chat the
// person last wrote in.
import type { About } from './types.ts'

export interface Situation {
  on: boolean
  /** A full text is open, or being searched. */
  reading: boolean
  /** The focused workspace is not the one whose chat is shown. */
  moved: boolean
  chat: string | null
  /** The chat the person wrote in last. */
  leader: string | null
  /** The chat picked by hand here before. */
  kept: string | null
  /** The chat that changed last; only used when nothing else is known. */
  suggested: string | null
}
export function decide(s: Situation): { go?: string | null; offer?: string } {
  if (!s.moved && s.chat && !s.on) return {}
  const must = s.moved || !s.chat
  const to = (s.on ? null : s.kept) ?? s.leader ?? (must ? s.suggested : null)
  if (!must && (!to || to === s.chat)) return {}
  if (s.reading && s.chat) return to ? { offer: to } : {}
  return { go: to }
}
export const ranked = (all: About[]): About[] => [...all].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))

/** The chat you wrote in last. An open one goes before any earlier session; `strict` gives nothing else while one is open. */
export function lastWritten(about: About[], open: string[], strict = false): string | null {
  const written = ranked(about.filter((x) => x.at !== null))
  const live = written.find((x) => open.includes(x.id))
  return (live ?? (strict && open.length ? undefined : written[0]))?.id ?? null
}
