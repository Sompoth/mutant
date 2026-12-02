import { afterEach, expect, it, vi } from 'vitest'
import { networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, unpackControls, type InputFrame } from '@mutant-io/shared'
import { ControlOutbox, PredictionClock } from './client-loops'
import { SnapshotClock } from './snapshot-clock'

const input = (seq: number): InputFrame => ({
  v: ARENA_PROTOCOL,
  seq,
  steering: { mode: 'direction', x: 1, y: 0 },
  ...(seq === 5 ? { split: true } : {}),
})

afterEach(() => vi.useRealTimers())

it('advances fixed prediction without a render and stops cleanly with fractional sampling', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const clock = new PredictionClock(),
    step = vi.fn()
  clock.start(step)
  vi.advanceTimersByTime(17)
  expect(clock.alpha).toBeCloseTo(0.51)
  clock.prepaid = true
  expect(clock.alpha).toBe(0)
  expect(clock.phase).toBeCloseTo(0.51)
  clock.prepaid = false
  vi.advanceTimersByTime(984)
  expect(step).toHaveBeenCalledTimes(simulationConfig.ticksPerSecond)
  clock.stop()
  vi.advanceTimersByTime(1000)
  expect(step).toHaveBeenCalledTimes(simulationConfig.ticksPerSecond)
})

it('flushes earlier movement before an edge, stops between packets and resumes in order', () => {
  const out = new ControlOutbox(),
    received: InputFrame[] = []
  let queued = 0
  for (let i = 1; i <= 5; i++) expect(out.add(input(i), 0)).toBe(true)
  expect(
    out.flush(
      1,
      () => queued,
      (packet) => {
        received.push(...unpackControls(packet)!)
        queued = net.socketHighWaterBytes + 1
      },
    ),
  ).toBe('congested')
  expect(received.map((f) => f.seq)).toEqual([1, 2, 3])
  expect(out.size).toBe(2)
  expect(
    out.flush(
      17,
      () => 0,
      (packet) => received.push(...unpackControls(packet)!),
    ),
  ).toBe('ready')
  expect(received).toEqual([1, 2, 3, 4, 5].map(input))
  expect(out.size).toBe(0)
})

it('bounds unsent history, expires stale actions and closes sustained or hard backpressure', () => {
  const out = new ControlOutbox(),
    send = vi.fn()
  for (let i = 1; i <= net.maxPredictionHistory; i++) expect(out.add(input(i), 0)).toBe(true)
  expect(out.add(input(net.maxPredictionHistory + 1), 1)).toBe(false)
  expect(out.flush(2000, () => 0, send)).toBe('reconnect')
  const idle = new ControlOutbox()
  expect(idle.flush(10, () => net.socketHighWaterBytes + 1, send)).toBe('congested')
  expect(idle.flush(11 + net.maxBlockedMs, () => net.socketHighWaterBytes + 1, send)).toBe(
    'reconnect',
  )
  expect(new ControlOutbox().flush(0, () => net.socketHardLimitBytes + 1, send)).toBe('reconnect')
  expect(send).not.toHaveBeenCalled()
})

it('samples a monotonic remote timeline once per timestamp and detects a delivery gap', () => {
  const clock = new SnapshotClock()
  clock.receive(6, 50, 1000, true)
  const initial = clock.displayTick
  clock.advanceTo(1050)
  const tick = clock.displayTick
  expect(tick).toBeGreaterThan(initial)
  clock.advanceTo(1050)
  clock.advanceTo(1030)
  expect(clock.displayTick).toBe(tick)
  expect(clock.deliveryStalled(1060)).toBe(false)
  expect(clock.deliveryStalled(1500)).toBe(true)
  clock.advanceTo(5000)
  expect(clock.displayTick).toBeCloseTo(
    6 + (net.extrapolationMs * simulationConfig.ticksPerSecond) / 1000,
  )
  clock.receive(126, 4050, 5000, false)
  expect(clock.deliveryStalled(5000)).toBe(false)
})
