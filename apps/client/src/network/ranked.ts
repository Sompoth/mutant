import type {
  QueueMode,
  QueueView,
  RankedProfile,
  RankedBoard,
  StandingsBoard,
  StandingsKind,
} from '@mutant-io/shared'
import { serviceRequest } from './social'
export const rankedProfile = (signal?: AbortSignal, mode: QueueMode = 'ranked-duel') =>
  serviceRequest<RankedProfile>('ranked', 'profile?mode=' + mode, undefined, signal)
export const queueStatus = (signal?: AbortSignal) =>
  serviceRequest<QueueView>('ranked', 'status', undefined, signal)
export const rankedBoard = (
  page: number,
  scope: 'public' | 'friends',
  signal?: AbortSignal,
  mode: QueueMode = 'ranked-duel',
) =>
  serviceRequest<RankedBoard>(
    'ranked',
    'leaderboard?page=' + page + '&scope=' + scope + '&mode=' + mode,
    undefined,
    signal,
  )
export async function joinQueue(mode: QueueMode = 'ranked-duel') {
  const p = await serviceRequest<{ challenge: string; region: string }>(
    'ranked',
    'probe?mode=' + mode,
    {},
  )
  return serviceRequest<QueueView>('ranked', 'join', { mode, ...p })
}
export const readyQueue = (matchId: string) =>
  serviceRequest<QueueView>('ranked', 'ready', { matchId })
export const cancelQueue = (matchId: string | null) =>
  serviceRequest<QueueView>('ranked', 'cancel', { matchId })
export const standings = (board: StandingsKind, limit: number, signal?: AbortSignal) =>
  serviceRequest<StandingsBoard>(
    'social',
    'standings?board=' + board + '&limit=' + limit,
    undefined,
    signal,
  )
