import { objectiveColors, worldEventRules, simulationConfig } from '@mutant-io/game-config'
import { eventRegion, type WorldEventState } from '@mutant-io/simulation'
import { Container, Graphics, Sprite, Texture } from 'pixi.js'

/** Keep event geometry for an entire phase. Draw-time motion uses sprite and layer transforms. */
export class EventField {
  readonly node = new Container()
  private readonly boundary = new Graphics()
  private readonly arms = new Graphics()
  private readonly tracers = new Container()
  private readonly rain: { sprite: Sprite; y: number }[] = []
  private last: WorldEventState | undefined
  constructor() {
    this.node.addChild(this.boundary, this.arms, this.tracers)
  }
  update(
    event: WorldEventState,
    seconds: number,
    quiet: boolean,
    left: number,
    top: number,
    right: number,
    bottom: number,
    tick: number,
  ) {
    const region = eventRegion(event)
    this.node.visible =
      !!region &&
      ((region.center.x + region.radius >= left &&
        region.center.y + region.radius >= top &&
        region.center.x - region.radius <= right &&
        region.center.y - region.radius <= bottom) ||
        (!!event.exit &&
          event.exit.x + region.radius >= left &&
          event.exit.x - region.radius <= right &&
          event.exit.y + region.radius >= top &&
          event.exit.y - region.radius <= bottom))
    if (!region || !this.node.visible) return
    const { center, radius: r } = region
    if (this.last?.id !== event.id || this.last?.phase !== event.phase) {
      this.last = event
      this.node.position.set(center.x, center.y)
      const gold = region.kind === 'golden-rain',
        warn = event.phase === 'announced',
        ink = objectiveColors[region.kind]
      const g = this.boundary.clear()
      g.circle(0, 0, r)
        .fill({ color: ink, alpha: warn ? 0.022 : 0.05 })
        .stroke({ color: ink, width: 3, alpha: 0.62 })
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 8,
          x = Math.cos(a),
          y = Math.sin(a)
        g.moveTo(x * (r - 10), y * (r - 10)).lineTo(x * r, y * r)
      }
      g.stroke({ color: ink, width: 3, alpha: 0.72 })
      this.arms.clear()
      this.arms.visible = region.kind === 'black-hole'
      this.tracers.visible = gold && !warn
      if (region.kind === 'black-hole') {
        const core = worldEventRules['black-hole'].coreRadius
        g.circle(0, 0, core)
          .fill({ color: 0x29162e, alpha: warn ? 0.28 : 0.65 })
          .stroke({ color: 0xffaeca, width: 3, alpha: 0.87 })
        for (let arm = 0; arm < 3; arm++)
          for (let i = 0; i <= 36; i++) {
            const t = i / 36,
              a = (arm * Math.PI * 2) / 3 + t * 2.6,
              ring = (0.1 + 0.8 * t) * r
            if (i === 0) this.arms.moveTo(Math.cos(a) * ring, Math.sin(a) * ring)
            else this.arms.lineTo(Math.cos(a) * ring, Math.sin(a) * ring)
          }
        this.arms.stroke({ color: ink, width: 2, alpha: warn ? 0.14 : 0.29 })
        g.circle(0, 0, core * 0.3)
          .fill({ color: 0x120e21, alpha: 0.8 })
          .stroke({ color: ink, width: 3, alpha: 0.68 })
      } else if (!gold) {
        const sides = region.kind === 'world-boss' ? 9 : region.kind === 'king-arena' ? 5 : 4
        const core =
          region.kind === 'world-boss' ? worldEventRules['world-boss'].coreRadius : r * 0.4
        for (let i = 0; i < sides * 2; i++) {
          const a = (i * Math.PI) / sides,
            dist = i % 2 ? core * 0.68 : core
          const x = Math.sin(a) * dist,
            y = Math.cos(a) * dist
          if (i) g.lineTo(x, y)
          else g.moveTo(x, y)
        }
        g.closePath().fill({ color: ink, alpha: 0.24 }).stroke({ color: ink, width: 4, alpha: 0.8 })
        if (event.exit) {
          const dx = event.exit.x - center.x,
            dy = event.exit.y - center.y
          g.circle(dx, dy, r)
            .fill({ color: ink, alpha: 0.08 })
            .stroke({ color: ink, width: 4, alpha: 0.8 })
          g.circle(dx, dy, r * 0.5).stroke({ color: ink, width: 3, alpha: 0.6 })
        }
      } else if (!warn) {
        for (let i = 0; i < 32; i++) {
          let drop = this.rain[i]
          if (!drop) {
            const sprite = new Sprite(Texture.WHITE)
            sprite.anchor.set(0.5)
            sprite.setSize(2, Math.hypot(4, 10))
            sprite.rotation = Math.atan2(4, 10)
            sprite.tint = ink
            sprite.alpha = 0.38
            this.tracers.addChild(sprite)
            drop = { sprite, y: 0 }
            this.rain.push(drop)
          }
          const a = i * 2.399963229728653,
            band = r * 0.89 * Math.sqrt((i + 0.5) / 32)
          drop.sprite.x = Math.cos(a) * band
          drop.y = Math.sin(a) * band
        }
      }
    }
    this.boundary.alpha =
      region.kind === 'world-boss' &&
      event.pulseAt !== undefined &&
      !quiet &&
      event.pulseAt - tick < simulationConfig.ticksPerSecond
        ? 0.73 + 0.27 * Math.cos(seconds * 16)
        : 1
    const time = quiet ? 0 : seconds
    if (this.arms.visible) this.arms.rotation = time * 0.18
    if (this.tracers.visible)
      for (let i = 0; i < this.rain.length; i++) {
        const drop = this.rain[i]!
        drop.sprite.y = drop.y + ((i * 23 + time * 26) % 42) - 21
      }
  }
}
