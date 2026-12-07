import { expect, it } from 'vitest'
import type { DirectoryView, QueueMode } from '@mutant-io/shared'
import { modeChoice, type LobbyMode } from './lobby-modes'

const empty: DirectoryView = { rooms: [], humans: 0, bots: 0 }
const queues: readonly [QueueMode, string, 'rankedQueue' | 'duoQueue' | 'survivalQueue'][] = [
  ['ranked-duel', 'Find Ranked Match', 'rankedQueue'],
  ['duo-battle', 'Find Duo Match', 'duoQueue'],
  ['ranked-survival', 'Find Survival Match', 'survivalQueue'],
]
it.each(queues)(
  'routes %s exclusively through its advertised matchmaking action',
  (mode, cta, flag) => {
    expect(modeChoice(mode, { ...empty, [flag]: true }, null)).toEqual({
      cta,
      intent: { kind: 'ranked', mode },
      status: 'Sign in to compete',
    })
    for (const directory of [undefined, null, empty])
      expect(modeChoice(mode, directory, null).intent).toBeUndefined()
  },
)
it('keeps stock, preview, private and AI launches distinct', () => {
  const advertised: DirectoryView = {
    ...empty,
    competitiveModes: ['ranked-duel', 'practice-duel', 'team-wars'],
  }
  expect(modeChoice('ranked-duel', advertised, null).intent).toBeUndefined()
  expect(modeChoice('team-wars', advertised, null)).toMatchObject({
    cta: 'Enter Unrated Preview',
    intent: { kind: 'competitive', mode: 'team-wars' },
  })
  expect(modeChoice('practice', advertised, null)).toMatchObject({
    cta: 'Start Practice',
    intent: { kind: 'competitive', mode: 'practice-duel' },
  })
  expect(modeChoice('private', empty, null).intent).toEqual({ kind: 'private' })
  for (const dir of [null, empty, advertised])
    expect(modeChoice('endless', dir, null).intent).toEqual({ kind: 'quick' })
  for (const mode of ['practice', 'team-wars'] as const satisfies readonly LobbyMode[])
    expect(modeChoice(mode, null, null).intent).toBeUndefined()
})
