import { Container, Sprite } from 'pixi.js'
import type { ArenaEvent } from '@mutant-io/simulation'
import type { LightArt } from './atmosphere'
import { graphicsPresets, type PresentationSettings } from '../game/preferences'

interface Particle {
  sprite: Sprite
  age: number
  life: number
  x: number
  y: number
  dx: number
  dy: number
  size: number
  growth: number
  alpha: number
  target: number
}
const colors = {
  evolve: 0xb1ffe6,
  tool: 0x94e5ff,
  'ability-start': 0xd7f2ff,
  'ability-end': 0x8da9c6,
  spawn: 0x7fffe0,
  split: 0x83efff,
  eject: 0xffcc7b,
  merge: 0xb1b7ff,
  feed: 0x99ffd6,
  consume: 0xdeb6ff,
  fracture: 0xffae73,
  death: 0xff899b,
}

export class FieldFeedback {
  readonly node = new Container()
  private pool: Particle[] = []
  private shake = 0
  constructor(
    private lights: LightArt,
    private settings: PresentationSettings,
  ) {}
  private emit(
    x: number,
    y: number,
    dx: number,
    dy: number,
    size: number,
    growth: number,
    life: number,
    color: number,
    ring = false,
    target = 0,
    alpha = 1,
  ) {
    const limit = graphicsPresets[this.settings.get().quality].particles
    let p = this.pool.find((particle, index) => index < limit && !particle.sprite.visible)
    if (!p && this.pool.length < limit) {
      const sprite = new Sprite()
      sprite.anchor.set(0.5)
      this.node.addChild(sprite)
      p = {
        sprite,
        age: 0,
        life: 0,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        size: 0,
        growth: 0,
        alpha: 1,
        target: 0,
      }
      this.pool.push(p)
    }
    if (!p) return
    Object.assign(p, { age: 0, life, x, y, dx, dy, size, growth, alpha, target })
    p.sprite.texture = ring ? this.lights.ring : this.lights.food
    p.sprite.visible = true
    p.sprite.tint = color
    p.sprite.position.set(x, y)
    p.sprite.width = p.sprite.height = size
    p.sprite.alpha = alpha
  }
  event(e: ArenaEvent, local: boolean) {
    if (this.settings.reduced) return
    const color = e.species
        ? { predator: 0xff875d, titan: 0x91d6ff, spiky: 0xffcc62, phantom: 0xd6aaff }[e.species]
        : colors[e.kind],
      r = e.radius
    if (e.kind === 'tool') {
      if (e.tool === 'disruptor') {
        const dx = e.x - e.fromX,
          dy = e.y - e.fromY
        for (let i = 0; i < 5; i++) {
          const t = i / 5
          this.emit(
            e.fromX + t * dx,
            e.fromY + t * dy,
            (1 - t) * dx,
            (1 - t) * dy,
            11 + i,
            -0.35,
            0.16,
            color,
          )
        }
      } else {
        const tint = e.tool === 'dust' ? 0xe1b4ff : 0x9cf4d2
        this.emit(e.x, e.y, 0, 0, r * 0.4, 4, 0.38, tint, true)
        if (e.tool === 'dust')
          for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4
            this.emit(e.x, e.y, r * Math.cos(a), r * Math.sin(a), 16, -0.5, 0.42, tint)
          }
      }
      return
    }
    if (e.kind === 'feed' || e.kind === 'merge' || e.kind === 'consume') {
      this.emit(
        e.fromX,
        e.fromY,
        e.x - e.fromX,
        e.y - e.fromY,
        e.kind === 'feed' ? 15 : r * 0.8,
        -0.65,
        0.24,
        color,
        false,
        e.cellId,
      )
    }
    if (e.kind === 'evolve') {
      this.emit(e.x, e.y, 0, 0, r * 2.45, -0.55, 0.6, color, true)
      this.emit(e.x, e.y, 0, 0, r, 1.8, 0.64, color, true)
    }
    if (e.kind === 'feed') return
    if (e.kind === 'eject') {
      this.emit(e.fromX, e.fromY, 0, 0, 13, 1.3, 0.26, color, true)
      return
    }
    this.emit(e.x, e.y, 0, 0, r * 1.8, 1.15, 0.45, color, true, 0, 0.86)
    const pieces = e.kind === 'death' || e.kind === 'fracture' ? 12 : e.kind === 'consume' ? 7 : 4
    for (let i = 0; i < pieces; i++) {
      const a = e.cellId * 1.7 + i * 2.39996
      this.emit(
        e.x + Math.cos(a) * r * 0.5,
        e.y + Math.sin(a) * r * 0.5,
        Math.cos(a) * r * 1.5,
        Math.sin(a) * r * 1.5,
        7 + (i % 3) * 3,
        -0.7,
        0.28 + (i % 4) * 0.09,
        color,
      )
    }
    if (local && (e.kind === 'death' || e.kind === 'fracture' || e.kind === 'consume'))
      this.shake = e.kind === 'death' ? 3.5 : 2.1
  }
  trail(x: number, y: number, r: number) {
    if (!this.settings.reduced && graphicsPresets[this.settings.get().quality].trails)
      this.emit(x, y, 0, 0, r * 1.3, -0.65, 0.32, 0x66e9cc, false, 0, 0.24)
  }
  update(
    dt: number,
    seconds: number,
    position: (id: number) => { x: number; y: number } | undefined,
  ) {
    const max = graphicsPresets[this.settings.get().quality].particles,
      quiet = this.settings.reduced
    for (const [i, p] of this.pool.entries()) {
      if (!p.sprite.visible) continue
      p.age += dt
      if (p.age >= p.life || i >= max || quiet) {
        p.sprite.visible = false
        continue
      }
      const t = p.age / p.life,
        end = p.target ? position(p.target) : undefined
      const dx = end ? end.x - p.x : p.dx,
        dy = end ? end.y - p.y : p.dy
      p.sprite.position.set(p.x + dx * t, p.y + dy * t)
      p.sprite.width = p.sprite.height = p.size * (1 + t * p.growth)
      p.sprite.alpha = p.alpha * (1 - t)
    }
    this.shake = quiet ? 0 : this.shake * Math.exp(-dt * 11)
    return { x: Math.sin(seconds * 84) * this.shake, y: Math.cos(seconds * 69) * this.shake }
  }
  clear() {
    for (const p of this.pool) p.sprite.visible = false
    this.shake = 0
  }
}
