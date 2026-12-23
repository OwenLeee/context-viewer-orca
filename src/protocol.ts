import type { About, ChatList, EntriesAnswer, Packed, Piece, StepsAnswer } from './types.ts'

declare module 'orca' {
  interface PluginRequests {
    chats: { output: ChatList }
    steps: { input: { id: string; epoch?: string; since?: number; skip?: number }; output: Packed<StepsAnswer, 'steps'> }
    entries: { input: { id: string; step: number }; output: Packed<EntriesAnswer, 'items'> | null }
    /** Names, and when you last wrote in each chat; newest first. */
    about: { input: { ids: string[] }; output: About[] }
    text: { input: { id: string; ref: string; from: number }; output: Piece | null }
  }
}
