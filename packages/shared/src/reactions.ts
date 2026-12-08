/** Emoji reactions shown above an owner's cells. They travel as small room messages. */

export interface ReactionEntry {
  readonly id: string
  readonly glyph: string
  /** Spoken and tooltip text. */
  readonly label: string
}
export interface ReactionPack {
  readonly id: string
  readonly name: string
  /** Ten entries, bound to F1 through F10 in order. */
  readonly entries: readonly ReactionEntry[]
}

const pack = (id: string, name: string, entries: [string, string, string][]): ReactionPack =>
  Object.freeze({
    id,
    name,
    entries: Object.freeze(
      entries.map(([entry, glyph, label]) => Object.freeze({ id: entry, glyph, label })),
    ),
  })

/** Backquote cycles the packs. Each entry ID is unique across every pack. */
export const reactionPacks: readonly ReactionPack[] = Object.freeze([
  pack('mood', 'Mood', [
    ['happy', '😄', 'Happy'],
    ['smile', '🙂', 'Smile'],
    ['laugh', '😂', 'Laughing'],
    ['love', '😍', 'Love it'],
    ['cool', '😎', 'Cool'],
    ['wow', '😮', 'Wow'],
    ['angry', '😠', 'Angry'],
    ['cry', '😢', 'Crying'],
    ['scared', '😱', 'Scared'],
    ['sleepy', '😴', 'Sleepy'],
  ]),
  pack('team', 'Team', [
    ['help', '🆘', 'Help me'],
    ['feed', '🍽️', 'Feed me pellets'],
    ['gift', '🎁', 'Take my mass'],
    ['follow', '👉', 'Follow me'],
    ['regroup', '🧲', 'Regroup'],
    ['attack', '⚔️', 'Attack'],
    ['defend', '🛡️', 'Defend'],
    ['danger', '⚠️', 'Danger'],
    ['split', '✂️', 'Split now'],
    ['run', '🏃', 'Run'],
  ]),
  pack('banter', 'Banter', [
    ['hello', '👋', 'Hello'],
    ['thanks', '🙏', 'Thanks'],
    ['yes', '👍', 'Yes'],
    ['no', '👎', 'No'],
    ['sorry', '😅', 'Sorry'],
    ['truce', '🤝', 'Truce?'],
    ['taunt', '😈', 'Come at me'],
    ['oops', '🤡', 'Oops'],
    ['fire', '🔥', 'On fire'],
    ['gg', '🏆', 'Good game'],
  ]),
])

const entries = new Map(reactionPacks.flatMap((p) => p.entries.map((e) => [e.id, e] as const)))
export type Reaction = string

export function isReaction(value: unknown): value is Reaction {
  return typeof value === 'string' && entries.has(value)
}
export function reactionEntry(id: Reaction): ReactionEntry | undefined {
  return entries.get(id)
}

/** Server message: an owner's reaction, shown until the host tick `until`. */
export interface ArenaReaction {
  owner: number
  reaction: Reaction
  until: number
}
