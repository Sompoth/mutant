import { describe, expect, it } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import {
  ARENA_PROTOCOL,
  guestName,
  isInputFrame,
  packControls,
  unpackControls,
  validJoin,
} from '../src/index.js'

const idle = { v: ARENA_PROTOCOL, seq: 1, steering: { mode: 'idle' } }
describe('public input boundary', () => {
  it('accepts bounded intentions and a safe sequence', () => {
    expect(isInputFrame(idle)).toBe(true)
    const shot = {
      ...idle,
      steering: { mode: 'direction' as const, x: 0, y: 1 },
      eject: true,
      ejectTarget: { x: 0, y: arenaConfig.size },
    }
    const held = { ...idle, steering: shot.steering, seq: 2 }
    expect(unpackControls(packControls([shot, held]))).toEqual([shot, held])
    expect(isInputFrame({ ...idle, view: 0 })).toBe(true)
    expect(isInputFrame({ ...idle, view: 4096 })).toBe(true)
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
    { ...idle, ejectTarget: { x: 1, y: 1 } },
    { ...idle, eject: true, ejectTarget: { x: -1, y: 40 } },
    { ...idle, eject: true, ejectTarget: { x: 10, y: Infinity } },
    { ...idle, eject: true, ejectTarget: { x: 10, y: 20, id: 3 } },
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
    { ...idle, consumed: 17 },
    { ...idle, attackerId: 1, targetId: 17 },
    { ...idle, mass: 8 },
    { ...idle, view: -1 },
    { ...idle, view: 1.5 },
    { ...idle, view: '12' },
    { ...idle, v: 8, view: 12 },
  ])('ignores malformed input (%#)', (value) => expect(isInputFrame(value)).toBe(false))
  it('normalizes guest labels independently of identity', () => {
    expect(guestName('  Ａlpha!   β_2 ', 3)).toBe('Alpha β_2')
    expect(guestName('✨', 3)).toBe('Guest 3')
    expect(validJoin({ v: ARENA_PROTOCOL, nickname: 'a'.repeat(65) })).toBe(false)
    expect(validJoin({ v: ARENA_PROTOCOL, sessionId: 'someone else' })).toBe(false)
    expect(validJoin({ v: ARENA_PROTOCOL - 1 })).toBe(false)
  })
})

describe('presentation view in control batches', () => {
  it('carries the first view once and advances it one tick per step', () => {
    const frames = [1, 2, 3].map((n) => ({
      ...idle,
      steering: { mode: 'idle' as const },
      seq: 10 + n,
      view: 40 + n,
    }))
    const batch = packControls(frames)
    expect(batch.view).toBe(41)
    expect(batch.steps.every((s) => s === null || !('view' in s))).toBe(true)
    expect(unpackControls(structuredClone(batch))).toEqual(frames)
  })
  it.each([
    [8, 8, 9],
    [8, 10, 11],
  ])(
    'preserves commands without a synthetic view during a display clock stall or jump (%i, %i, %i)',
    (a, b, c) => {
      const frames = [a, b, c].map((view, i) => ({
        ...idle,
        steering: { mode: 'idle' as const },
        seq: 1 + i,
        view,
        ...(i === 1 ? { split: true } : {}),
      }))
      const packed = packControls(frames)
      expect(packed.view).toBeUndefined()
      expect(unpackControls(packed)).toEqual(
        frames.map(({ view, ...cmd }) => {
          void view
          return cmd
        }),
      )
    },
  )
  it('rejects a malformed or per-step view', () => {
    expect(
      unpackControls({ first: 1, view: -2, steps: [idle.steering && { steering: idle.steering }] }),
    ).toBeUndefined()
    expect(
      unpackControls({ first: 1, steps: [{ steering: idle.steering, view: 3 }] }),
    ).toBeUndefined()
    expect(unpackControls({ first: 1, steps: [{ steering: idle.steering }] })).toEqual([
      { ...idle },
    ])
  })
})
