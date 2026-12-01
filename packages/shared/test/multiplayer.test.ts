import { describe, expect, it } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, guestName, isInputFrame, validJoin } from '../src/index.js'

const idle = { v: ARENA_PROTOCOL, seq: 1, steering: { mode: 'idle' } }
describe('public input boundary', () => {
  it('accepts bounded intentions and a safe sequence', () => {
    expect(isInputFrame(idle)).toBe(true)
    expect(isInputFrame({ ...idle, buyTool: 'dust' })).toBe(true)
    expect(isInputFrame({ ...idle, buyTool: 'wave', tool: 'wave' })).toBe(true)
    expect(
      isInputFrame({
        ...idle,
        steering: { mode: 'target', x: 0, y: arenaConfig.size },
        eject: true,
      }),
    ).toBe(true)
    expect(
      isInputFrame({ ...idle, steering: { mode: 'direction', x: 0.6, y: -0.8 }, split: true }),
    ).toBe(true)
  })
  it.each([
    { ...idle, v: ARENA_PROTOCOL - 1, buyTool: 'dust' },
    { ...idle, buyTool: 'unknown' },
    { ...idle, buyTool: { id: 'wave', cost: 0 } },
    { ...idle, buyTool: 'dust', uses: 2 },
    { ...idle, toolCharges: { disruptor: 3 } },
    { ...idle, ability: 'yes' },
    { ...idle, evolve: 'hybrid' },
    { ...idle, abilityUntil: 100 },
    null,
    [],
    { ...idle, v: 0 },
    { ...idle, seq: 0 },
    { ...idle, seq: 2 ** 53 },
    { ...idle, seq: 1.5 },
    { ...idle, steering: { mode: 'direction', x: 1, y: 1 } },
    { ...idle, steering: { mode: 'target', x: NaN, y: 0 } },
    { ...idle, steering: { mode: 'target', x: 0, y: Infinity } },
    { ...idle, steering: { mode: 'target', x: -1, y: 3 } },
    { ...idle, steering: { mode: 'teleport' } },
    { ...idle, split: 2 },
    { ...idle, owner: 9 },
    { ...idle, mass: 8 },
  ])('ignores malformed input (%#)', (value) => expect(isInputFrame(value)).toBe(false))
  it('normalizes guest labels independently of identity', () => {
    expect(guestName('  Ａlpha!   β_2 ', 3)).toBe('Alpha β_2')
    expect(guestName('✨', 3)).toBe('Guest 3')
    expect(validJoin({ v: ARENA_PROTOCOL, nickname: 'a'.repeat(65) })).toBe(false)
    expect(validJoin({ v: ARENA_PROTOCOL, sessionId: 'someone else' })).toBe(false)
    expect(validJoin({ v: ARENA_PROTOCOL - 1 })).toBe(false)
  })
})
