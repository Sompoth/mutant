import { expect, it, vi } from 'vitest'
import { Arena, type EventPhase, type Food } from '@mutant-io/simulation'
import { readArenaOptions } from '../src/config.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it.each([
  'golden-rain',
  'black-hole',
  'treasure-zone',
  'world-boss',
  'portals',
  'king-arena',
] as const)(
  'sends %s to independent late joiners and reconnecting owners in all six phases',
  async (kind) => {
    const a = new Arena(12, 0)
    const server = createGameServer({
      handleSignals: false,
      arena: { createWorld: () => a, populationTarget: 0, protectionSeconds: 0, eventTools: true },
    })
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Expected listener')
    const endpoint = 'ws://127.0.0.1:' + addr.port
    const peers = new Set<ArenaPeer>()
    try {
      let owner = await ArenaPeer.join(endpoint, 'Owner')
      peers.add(owner)
      await vi.waitFor(() => expect(owner.frame?.worldEvent.phase).toBe('scheduled'))
      const id = owner.frame!.self.id,
        c = [...a.players.get(id)!.cells][0]!
      const phases: EventPhase[] = [
        'scheduled',
        'announced',
        'active',
        'ending',
        'completed',
        'cooldown',
      ]
      for (const phase of phases) {
        if (phase === 'announced') owner.room.send('event-control', kind)
        else if (phase !== 'scheduled') {
          const until = a.worldEvents.state.until
          while (a.tick < until) a.step()
        }
        await vi.waitFor(() => expect(owner.frame?.worldEvent.phase).toBe(phase))
        if (phase === 'active') {
          if (kind === 'golden-rain' || kind === 'treasure-zone') {
            const food = [...a.entities.values()].find(
              (f): f is Food => f.kind === 'food' && f.eventId !== undefined,
            )!
            c.x = food.x
            c.y = food.y
            a.index.update(c)
            await vi.waitFor(() =>
              expect(owner.frame?.participation?.goldCollected).toBeGreaterThan(0),
            )
          } else if (kind === 'black-hole') {
            const e = a.worldEvents.state.center!
            c.x = e.x
            c.y = e.y
            a.index.update(c)
            const f = a.addFood({ x: c.x + 320, y: c.y })
            await vi.waitFor(() =>
              expect(owner.frame?.participation?.massDrained).toBeGreaterThan(0),
            )
            await vi.waitFor(() => expect(owner.bodies.has(f.id)).toBe(true))
            const first = owner.bodies.get(f.id)!.x
            await vi.waitFor(() => expect(owner.bodies.get(f.id)!.x).toBeLessThan(first))
          }
        }
        if (phase === 'active' && kind === 'king-arena') {
          c.x = 1000
          c.y = 1000
          a.index.update(c)
        }
        const late = await ArenaPeer.join(endpoint, 'Late', owner.room.roomId)
        peers.add(late)
        await vi.waitFor(() => expect(late.frame?.worldEvent).toEqual(owner.frame!.worldEvent))
        expect(late.frame!.participation).toBeNull()
        const previous = owner.frame!.participation,
          token = owner.room.reconnectionToken
        await owner.interrupt()
        await vi.waitFor(() => expect(late.standings.connected).toBe(1), { timeout: 2500 })
        owner = await ArenaPeer.reconnect(endpoint, token)
        peers.add(owner)
        await vi.waitFor(() => expect(owner.frame?.worldEvent).toEqual(late.frame!.worldEvent))
        expect(owner.frame!.self.id).toBe(id)
        if (previous) {
          expect(owner.frame!.participation!.massGained).toBeGreaterThanOrEqual(previous.massGained)
          expect(owner.frame!.participation!.exposureTicks).toBeGreaterThanOrEqual(
            previous.exposureTicks,
          )
        }
        if (phase === 'completed' || phase === 'cooldown')
          expect(
            [...owner.bodies.values()].some((f) => f.kind === 'food' && f.eventId !== undefined),
          ).toBe(false)
        await late.leave()
        peers.delete(late)
      }
    } finally {
      await Promise.all([...peers].map((p) => p.leave()))
      await server.multiplayer.gracefullyShutdown(false)
    }
  },
  20000,
)

it('does not grant event controls to production rooms or accept event state or reward claims', async () => {
  expect(readArenaOptions({ NODE_ENV: 'production' }, true).eventTools).toBe(false)
  vi.stubEnv('NODE_ENV', 'production')
  const a = new Arena(3, 0),
    server = createGameServer({
      handleSignals: false,
      arena: { createWorld: () => a, populationTarget: 0, eventTools: true },
    })
  let p: ArenaPeer | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Expected listener')
    p = await ArenaPeer.join('ws://127.0.0.1:' + addr.port, 'Guest')
    await vi.waitFor(() => expect(p?.frame).toBeDefined())
    p.room.send('event-control', 'golden-rain')
    p.room.send('event-control', { phase: 'active', massGained: 999 })
    const tick = a.tick
    await vi.waitFor(() => expect(p!.frame!.tick).toBeGreaterThan(tick))
    expect(p.frame!.eventTools).toBeUndefined()
    expect(p.frame!.worldEvent.phase).toBe('scheduled')
    expect(p.frame!.participation).toBeNull()
  } finally {
    await p?.leave()
    await server.multiplayer.gracefullyShutdown(false)
    vi.unstubAllEnvs()
  }
})
