import { describe, expect, it } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { parsePreferences } from './preferences'
import { regionAt, surveyArena } from './arena-hud'
import { AdaptiveResolution } from '../rendering/adaptive-resolution'
import { LocalSession } from './local-session'

describe('client presentation', () => {
  it('accepts valid preferences and recovers from corrupt or old storage', () => {
    const guest = {
      nickname: '',
      controls: 'pointer',
      contrast: false,
      muteSignals: false,
      sharePlaytest: false,
    }
    expect(parsePreferences({ quality: 'ultra' }).quality).toBe('ultra')
    expect(parsePreferences({ sharePlaytest: true }).sharePlaytest).toBe(true)
    expect(parsePreferences(null)).toEqual({
      ...guest,
      quality: 'high',
      motion: 'system',
      music: 0,
      effects: 55,
    })
    expect(
      parsePreferences({ quality: 'broken', motion: 'full', music: Infinity, effects: 200 }),
    ).toEqual({ ...guest, quality: 'high', motion: 'full', music: 0, effects: 100 })
    expect(
      parsePreferences({ quality: 'low', motion: 'reduced', music: 34.6, effects: 0 }),
    ).toEqual({ ...guest, quality: 'low', motion: 'reduced', music: 35, effects: 0 })
  })
  it('adapts only after sustained slow frames and recovers with separate headroom', () => {
    const quality = new AdaptiveResolution()
    quality.reset(2)
    const frames = (ms: number, count: number) => {
      for (let i = 0; i < count; i++) quality.sample(ms)
    }
    frames(1000 / 144, 600)
    quality.sample(85)
    frames(1000 / 60, 200)
    expect(quality.value).toBe(2)
    quality.reset(2)
    frames(25, 60)
    expect(quality.value).toBe(1.5)
    frames(16, 96)
    frames(16, 180)
    expect(quality.value).toBe(1.5)
    frames(16, 1000)
    expect(quality.value).toBe(2)
    quality.reset(2)
    frames(30, 100)
    expect(quality.value).toBe(2)
    frames(30, 500)
    expect(quality.value).toBe(2)
    quality.reset(1, 1)
    frames(31, 300)
    expect(quality.value).toBe(1)
    quality.reset(1)
    frames(25, 60)
    expect(quality.value).toBe(0.75)
    quality.reset(1)
    frames(1500, 100)
    expect(quality.value).toBe(1)
  })
  it('ranks living owners by actual total mass and maps the region from world position', () => {
    const arena = new Arena(3, 0),
      p = arena.addPlayer({ x: 500, y: 500 }, 40)
    arena.addPlayer({ x: 700, y: 600 }, 65)
    const victim = arena.addPlayer({ x: 500, y: 500 }, 12)
    expect(surveyArena(arena, p).rank).toBe(2)
    arena.step()
    const view = surveyArena(arena, p)
    expect(view.population).toBe(2)
    expect(view.contacts.find((c) => c.id === victim.id)).toBeUndefined()
    expect(view.leaders.find((c) => c.local)?.mass).toBe(52)
    expect([regionAt(400, 800), regionAt(9000, 7000), regionAt(6000, 6000)]).toEqual([
      'Glass Shoals',
      'Violet Shelf',
      'Primordial Basin',
    ])
  })
  it('uses the same displayed precision and owner tie-break for current and lifetime rank', () => {
    const arena = new Arena(4, 0)
    const first = arena.addPlayer({ x: 400, y: 400 }, 40)
    const second = arena.addPlayer({ x: 900, y: 900 }, 40.004)
    arena.step()
    expect(first.bestRank).toBe(1)
    expect(second.bestRank).toBe(surveyArena(arena, second).rank)
    expect(second.bestRank).toBe(2)
  })
  it('delivers local effects on committed ticks and stops delivery after unsubscribe', () => {
    const session = new LocalSession(),
      events: string[] = []
    const off = session.onFeedback((e) => {
      if (e.owner === session.world.player.id) events.push(e.kind)
    })
    session.signalSpawn()
    session.action('split')
    session.frame(249, 1366, 768)
    expect(session.getSnapshot().splitCooldown).toBeGreaterThan(0)
    expect(events).toContain('spawn')
    expect(events.filter((k) => k === 'split')).toHaveLength(1)
    off()
    const count = events.length
    session.reset(1701)
    session.action('eject')
    session.frame(55, 1366, 768)
    expect(events).toHaveLength(count)
  })
})
