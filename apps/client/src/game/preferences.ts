export type Quality = 'low' | 'medium' | 'high' | 'ultra'
export type MotionMode = 'system' | 'reduced' | 'full'
export interface Preferences {
  nickname: string
  controls: 'pointer' | 'wasd'
  contrast: boolean
  muteSignals: boolean
  sharePlaytest: boolean
  quality: Quality
  motion: MotionMode
  music: number
  effects: number
}
const storageKey = 'mutant.presentation.v1'
const defaults: Preferences = {
  quality: 'high',
  motion: 'system',
  music: 0,
  effects: 55,
  nickname: '',
  controls: 'pointer',
  contrast: false,
  muteSignals: false,
  sharePlaytest: false,
}
export const graphicsPresets = {
  low: {
    minDpr: 0.75,
    dpr: 1,
    motes: 0,
    particles: 12,
    trails: false,
    deform: false,
    membraneHz: 0,
  },
  medium: {
    minDpr: 0.75,
    dpr: 1.5,
    motes: 15,
    particles: 44,
    trails: false,
    deform: true,
    membraneHz: 30,
  },
  high: { minDpr: 1, dpr: 2, motes: 32, particles: 80, trails: true, deform: true, membraneHz: 60 },
  ultra: {
    minDpr: 1,
    dpr: 2.5,
    motes: 48,
    particles: 112,
    trails: true,
    deform: true,
    membraneHz: 120,
  },
} as const

function volume(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(0, Math.min(100, value)))
    : fallback
}
export function parsePreferences(raw: unknown): Preferences {
  const value = raw && typeof raw === 'object' ? (raw as Partial<Preferences>) : {}
  return {
    nickname: typeof value.nickname === 'string' ? value.nickname.slice(0, 18) : '',
    controls: value.controls === 'wasd' ? 'wasd' : 'pointer',
    contrast: value.contrast === true,
    muteSignals: value.muteSignals === true,
    sharePlaytest: value.sharePlaytest === true,
    quality:
      value.quality === 'low' ||
      value.quality === 'medium' ||
      value.quality === 'high' ||
      value.quality === 'ultra'
        ? value.quality
        : defaults.quality,
    motion:
      value.motion === 'reduced' || value.motion === 'full' || value.motion === 'system'
        ? value.motion
        : defaults.motion,
    music: volume(value.music, defaults.music),
    effects: volume(value.effects, defaults.effects),
  }
}

export class PresentationSettings {
  private values = { ...defaults }
  private media = window.matchMedia('(prefers-reduced-motion: reduce)')
  private listeners = new Set<() => void>()
  constructor() {
    try {
      this.values = parsePreferences(JSON.parse(localStorage.getItem(storageKey) ?? 'null'))
    } catch {
      /* Storage can be unavailable. */
    }
  }
  get = () => this.values
  get reduced() {
    return (
      this.values.motion === 'reduced' || (this.values.motion === 'system' && this.media.matches)
    )
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(change: Partial<Preferences>) {
    this.values = parsePreferences({ ...this.values, ...change })
    try {
      localStorage.setItem(storageKey, JSON.stringify(this.values))
    } catch {
      /* In-memory settings still apply. */
    }
    this.listeners.forEach((listener) => listener())
  }
}
