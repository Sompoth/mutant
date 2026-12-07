import type { CompetitiveMode } from '@mutant-io/game-config'
import type { DirectoryView, LobbyAccount, QueueMode } from '@mutant-io/shared'
export type LobbyMode =
  | Exclude<CompetitiveMode, 'practice-duel'>
  | 'endless'
  | 'private'
  | 'practice'
type Intent =
  | { kind: 'quick' }
  | { kind: 'private' }
  | { kind: 'ranked'; mode: QueueMode }
  | { kind: 'competitive'; mode: CompetitiveMode }
interface Choice {
  cta: string
  status?: string
  intent?: Intent
}
export function modeChoice(
  id: LobbyMode,
  directory: DirectoryView | null | undefined,
  account: LobbyAccount | null,
): Choice {
  if (id === 'endless') return { cta: 'Quick Play', intent: { kind: 'quick' } }
  if (id === 'private') return { cta: 'Open Private Rooms', intent: { kind: 'private' } }
  const cta = {
    'ranked-duel': 'Find Ranked Match',
    'duo-battle': 'Find Duo Match',
    'ranked-survival': 'Find Survival Match',
    'team-wars': 'Enter Team Wars',
    practice: 'Start Practice',
  }[id]
  const queue =
    id === 'ranked-duel'
      ? directory?.rankedQueue
      : id === 'duo-battle'
        ? directory?.duoQueue
        : id === 'ranked-survival'
          ? directory?.survivalQueue
          : false
  if (queue && id !== 'practice' && id !== 'team-wars')
    return {
      cta,
      intent: { kind: 'ranked', mode: id },
      status: account?.duel
        ? id === 'ranked-duel'
          ? account.duel.rank + ' · ' + account.duel.rating
          : 'Ranked queue'
        : 'Sign in to compete',
    }
  const direct = id === 'practice' ? 'practice-duel' : id
  if (id !== 'ranked-duel' && directory?.competitiveModes?.includes(direct))
    return {
      cta: id === 'practice' ? cta : 'Enter Unrated Preview',
      intent: { kind: 'competitive', mode: direct },
      status: id === 'practice' ? 'Practice Duel' : 'Unrated preview',
    }
  return {
    cta,
    status:
      directory === null
        ? 'Server unavailable'
        : directory === undefined
          ? 'Checking availability…'
          : 'Coming Soon',
  }
}
