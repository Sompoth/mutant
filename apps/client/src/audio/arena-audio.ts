import type { ArenaEventKind } from '@mutant-io/simulation'
import type { PresentationSettings } from '../game/preferences'

type Note = readonly [
  from: number,
  to: number,
  duration: number,
  delay: number,
  wave: OscillatorType,
]
type Cue =
  | ArenaEventKind
  | 'golden-rain-warning'
  | 'golden-rain'
  | 'black-hole-warning'
  | 'black-hole'
const cues: Record<Cue, readonly Note[]> = {
  'golden-rain-warning': [
    [523, 659, 0.18, 0, 'sine'],
    [659, 784, 0.2, 0.18, 'sine'],
  ],
  'golden-rain': [
    [660, 988, 0.22, 0, 'triangle'],
    [880, 1320, 0.25, 0.11, 'sine'],
  ],
  'black-hole-warning': [
    [196, 130, 0.35, 0, 'triangle'],
    [147, 98, 0.4, 0.22, 'sine'],
  ],
  'black-hole': [
    [110, 46, 0.7, 0, 'triangle'],
    [147, 73, 0.6, 0.1, 'sine'],
  ],
  evolve: [
    [247, 494, 0.23, 0, 'triangle'],
    [370, 740, 0.3, 0.12, 'sine'],
  ],
  tool: [[610, 280, 0.12, 0, 'triangle']],
  'ability-start': [[250, 680, 0.17, 0, 'triangle']],
  'ability-end': [[480, 260, 0.16, 0, 'sine']],
  feed: [[560, 920, 0.08, 0, 'sine']],
  consume: [
    [190, 580, 0.22, 0, 'sine'],
    [570, 810, 0.13, 0.08, 'triangle'],
  ],
  split: [
    [350, 95, 0.16, 0, 'triangle'],
    [450, 670, 0.1, 0.05, 'sine'],
  ],
  merge: [
    [180, 420, 0.24, 0, 'sine'],
    [270, 630, 0.22, 0.04, 'sine'],
  ],
  eject: [[310, 125, 0.095, 0, 'triangle']],
  fracture: [
    [550, 130, 0.18, 0, 'sawtooth'],
    [420, 105, 0.15, 0.06, 'triangle'],
  ],
  death: [
    [190, 48, 0.54, 0, 'triangle'],
    [125, 50, 0.38, 0.12, 'sine'],
  ],
  transit: [
    [330, 880, 0.25, 0, 'sine'],
    [660, 440, 0.16, 0.09, 'triangle'],
  ],
  spawn: [
    [196, 294, 0.28, 0, 'sine'],
    [294, 440, 0.32, 0.11, 'sine'],
    [392, 587, 0.32, 0.2, 'sine'],
  ],
}

/** Locally synthesized sound. Only a user gesture creates or resumes the context. */
export class ArenaAudio {
  private ctx: AudioContext | undefined
  private fx?: GainNode
  private music?: GainNode
  private drones: OscillatorNode[] = []
  private voices = new Set<OscillatorNode>()
  private last = new Map<Cue, number>()

  constructor(private readonly settings: PresentationSettings) {}
  unlock() {
    try {
      if (!this.ctx) {
        this.ctx = new AudioContext()
        this.fx = this.ctx.createGain()
        this.music = this.ctx.createGain()
        this.fx.gain.value = 0
        this.music.gain.value = 0
        this.fx.connect(this.ctx.destination)
        this.music.connect(this.ctx.destination)
        this.apply()
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {})
    } catch {
      /* Unsupported or denied audio leaves visual play available. */
    }
  }
  apply = () => {
    const ctx = this.ctx
    if (!ctx || !this.fx || !this.music) return
    const { music, effects } = this.settings.get()
    this.fx.gain.setTargetAtTime((effects / 100) ** 2 * 0.26, ctx.currentTime, 0.025)
    this.music.gain.setTargetAtTime((music / 100) ** 2 * 0.058, ctx.currentTime, 0.15)
    if (music && !this.drones.length) {
      for (const [i, hz] of [98, 146.83, 196.4, 246.94].entries()) {
        const osc = ctx.createOscillator(),
          envelope = ctx.createGain(),
          lfo = ctx.createOscillator(),
          depth = ctx.createGain()
        osc.frequency.value = hz
        envelope.gain.value = 0.19
        lfo.frequency.value = 0.055 + i * 0.021
        depth.gain.value = 0.14
        lfo.connect(depth).connect(envelope.gain)
        osc.connect(envelope).connect(this.music)
        osc.onended = () => {
          osc.disconnect()
          envelope.disconnect()
          lfo.disconnect()
          depth.disconnect()
        }
        osc.start()
        lfo.start()
        this.drones.push(osc, lfo)
      }
    } else if (!music) this.stopMusic()
  }
  private stopMusic() {
    for (const osc of this.drones) osc.stop((this.ctx?.currentTime ?? 0) + 0.12)
    this.drones = []
  }
  play(kind: Cue) {
    const ctx = this.ctx
    if (!ctx || ctx.state !== 'running' || !this.fx || !this.settings.get().effects) return
    const now = ctx.currentTime
    if (now - (this.last.get(kind) ?? -1) < (kind === 'feed' ? 0.09 : 0.06)) return
    this.last.set(kind, now)
    for (const [from, to, duration, delay, wave] of cues[kind]) {
      if (this.voices.size >= 18) break
      const osc = ctx.createOscillator(),
        envelope = ctx.createGain(),
        start = now + delay
      osc.type = wave
      osc.frequency.setValueAtTime(from, start)
      osc.frequency.exponentialRampToValueAtTime(to, start + duration)
      envelope.gain.setValueAtTime(0.0001, start)
      envelope.gain.exponentialRampToValueAtTime(wave === 'sawtooth' ? 0.085 : 0.32, start + 0.012)
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      osc.connect(envelope).connect(this.fx)
      this.voices.add(osc)
      osc.onended = () => {
        this.voices.delete(osc)
        osc.disconnect()
        envelope.disconnect()
      }
      osc.start(start)
      osc.stop(start + duration + 0.015)
    }
  }
  visibility = () => {
    if (!this.ctx) return
    if (document.hidden) void this.ctx.suspend().catch(() => {})
    else void this.ctx.resume().catch(() => {})
  }
  dispose() {
    this.stopMusic()
    for (const voice of this.voices) voice.stop()
    this.voices.clear()
    this.last.clear()
    if (this.ctx) void this.ctx.close().catch(() => {})
    this.ctx = undefined
  }
}
