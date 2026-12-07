import type { DirectoryView, LobbyAccount } from '@mutant-io/shared'
import { modeChoice, type LobbyMode } from './lobby-modes'

/**
 * The player-facing roadmap. Features listed here are already in the game. Modes take their
 * status from the live room directory, so the roadmap never disagrees with the mode cards.
 * Edit this list to announce new work; keep it to things the team is committed to.
 */
export const liveFeatures = [
  ['Endless Arena', 'Grow, split and hunt in a shared arena with other players.'],
  ['Evolutions', 'Evolve into a species with its own ability as you grow.'],
  ['World events', 'Arena-wide events such as Golden Rain.'],
  ['Private rooms', 'Host a room and invite friends with a six-character code.'],
  ['Seasons', 'Season progression, the Battle Pass and daily missions.'],
  ['Shop and collection', 'Membranes and cosmetics, earned or bought with in-game currency.'],
  ['Friends and parties', 'Add friends, see who is online and play together.'],
] as const

const modes: readonly [LobbyMode, string, string][] = [
  ['practice', 'Practice Duel', 'One against one with an AI opponent.'],
  ['ranked-duel', 'Ranked Duel', 'One against one, with a seasonal rating.'],
  ['duo-battle', 'Duo Battle', 'Two against two, solo or with a friend.'],
  ['ranked-survival', 'Ranked Survival', 'The last organism alive wins.'],
  ['team-wars', 'Team Wars', 'Teams fight for control of the arena.'],
]

export type RoadmapStatus = 'live' | 'preview' | 'soon' | 'checking'
export interface RoadmapItem {
  name: string
  detail: string
  status: RoadmapStatus
}

export function roadmap(
  directory: DirectoryView | null | undefined,
  account: LobbyAccount | null,
): RoadmapItem[] {
  const items: RoadmapItem[] = liveFeatures.map(([name, detail]) => ({
    name,
    detail,
    status: 'live',
  }))
  for (const [id, name, detail] of modes) {
    const intent = modeChoice(id, directory, account).intent
    const status: RoadmapStatus = !intent
      ? directory === undefined
        ? 'checking'
        : 'soon'
      : intent.kind === 'competitive' && id !== 'practice'
        ? 'preview'
        : 'live'
    items.push({ name, detail, status })
  }
  return items
}
