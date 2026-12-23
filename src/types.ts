// What the worker and the panel say to each other. Types only: the panel imports it too.
import type { Key } from './i18n/index.ts'

/** Interface text by key. The panel writes it out in the reader's language; `v` holds session text as is. */
export interface Label {
  t: Key
  v?: Record<string, LabelValue>
}
export type LabelValue = string | number | Label | readonly (string | Label)[]
export type Kind = 'tool' | 'sys' | 'start' | 'res' | 'chat'

export interface Chat {
  id: string | null
  /** The title of its terminal tab; empty for other chats, whose name is in the log. */
  title: string
  /** Used when neither gives a name: the task, or how the chat began. */
  spare: string
  state: string | null
  open: boolean
  updatedAt: number | null
}
/** What a chat's log says: its name, and when you last wrote there. */
export interface About {
  id: string
  name: string
  at: number | null
  /** How the session begins: your first message, or else the first other content. */
  start: Label | null
}
export interface ChatList {
  workspace: { id: string; name: string } | null
  chats: Chat[]
  suggested: string | null
  /** Orca left out older sessions. */
  truncated: boolean
}
export interface Step {
  n: number
  title: Label
  /** Exact context size, or null when the log has no usage for this request. */
  total: number | null
  /** Exact change since step `from` (0: since nothing). */
  added: number | null
  from: number
  count: number
  /** Messages whose text could not be proved. */
  missing: number
  /** Messages taken out of the list without a compaction. */
  removed: number
  rev: number
}
export interface Compaction {
  /** Index of the first step after it. */
  at: number
  before: number | null
  after: number | null
}
export interface StepsAnswer {
  status: 'ok' | 'empty' | 'unsupported' | 'nolog'
  epoch: string
  rev: number
  count: number
  /** Steps that changed, in order; at most one page. */
  steps: Step[]
  more: boolean
  compactions: Compaction[]
}
export interface EntryRow {
  ref: string
  kind: Kind
  label: Label
  /** What the text leaves out. */
  notes?: Label[]
  /** Estimate. */
  tokens: number | null
  chars: number
  missing?: boolean
}
export interface EntriesAnswer {
  epoch: string
  items: EntryRow[]
  /** Rows left out because the answer would be too big. */
  more: number
  /** Estimated tokens per category for the whole context at this step. */
  cats: Record<Kind, number>
}
export interface Piece {
  text: string
  /** Where the next piece starts, or null at the end. */
  next: number | null
  length: number
}

/** An answer whose list travels as JSON text. */
export type Packed<T, K extends keyof T> = Omit<T, K> & Record<K, string>
