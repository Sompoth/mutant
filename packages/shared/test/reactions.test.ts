import { describe, expect, it } from 'vitest'
import { isReaction, reactionEntry, reactionPacks } from '@mutant-io/shared'

describe('emoji reactions', () => {
  it('offers packs of ten unique reactions for F1 to F10', () => {
    expect(reactionPacks.length).toBeGreaterThanOrEqual(3)
    for (const pack of reactionPacks) expect(pack.entries).toHaveLength(10)
    const ids = reactionPacks.flatMap((p) => p.entries.map((e) => e.id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ['happy', 'smile', 'angry', 'cry', 'feed', 'help', 'regroup', 'gg'])
      expect(isReaction(id)).toBe(true)
    expect(reactionEntry('feed')?.label).toMatch(/pellet/i)
  })
  it('accepts only catalogued reaction IDs', () => {
    for (const value of [
      '',
      'HAPPY',
      'happy ',
      '😄',
      7,
      null,
      undefined,
      { id: 'happy' },
      '__proto__',
    ])
      expect(isReaction(value)).toBe(false)
  })
})
