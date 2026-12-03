/** Surface-to-surface ranges in world units. Each tool has its own cooldown in seconds. */
export const counterToolIds = ['disruptor', 'dust', 'wave'] as const
export type CounterTool = (typeof counterToolIds)[number]
export const counterToolStartingUses = 1
export const counterTools = {
  disruptor: {
    name: 'Disruptor',
    key: '1',
    pack: { cost: 12, uses: 3 },
    range: 620,
    cooldown: 6,
    beamRadius: 7,
    description:
      'Fire from your mass center toward the cursor. The bolt ricochets off walls. The first rival hit loses an active shield or spiky carapace.',
  },
  dust: {
    name: 'Reveal Dust',
    key: '2',
    pack: { cost: 8, uses: 2 },
    range: 450,
    cooldown: 12,
    revealSeconds: 1.5,
    description:
      'Each cell emits dust that exposes nearby stealthed rivals to everyone for 1.5 seconds.',
  },
  wave: {
    name: 'Repulse Wave',
    key: '3',
    pack: { cost: 16, uses: 2 },
    range: 265,
    cooldown: 9,
    impulse: 680,
    maxImpulse: 760,
    description: 'Every cell emits a wave. Each rival cell takes the strongest push once.',
  },
} as const
export function isCounterTool(value: unknown): value is CounterTool {
  return counterToolIds.some((id) => id === value)
}
