import { simulationConfig } from '@mutant-io/game-config'
import { absorptionVerdict, type Cell, type AbsorptionVerdict } from '@mutant-io/simulation'
import { Container, Graphics, Text } from 'pixi.js'
import type { GameSession } from '../game/session'

const maxRows = 6
const reasons: Record<NonNullable<AbsorptionVerdict['reason']>, string> = {
  'attacker-phased': 'you are phased',
  'same-owner': 'same owner',
  'attacker-protected': 'your spawn shield',
  'target-protected': 'their spawn shield',
  'attacker-defending': 'your ability blocks duels',
  'target-defending': 'their ability blocks duels',
  'mass-ratio': 'mass ratio too low',
  'owner-grace': 'own pellet grace',
  distance: 'not covered enough',
  'world-fit': 'merged disc too large',
}

/**
 * Development-only absorption inspector. Solid rings are drawn poses; thin rings are the host's
 * latest poses. Each row evaluates the shared rule on host poses in both directions.
 */
export class CollisionOverlay {
  readonly node = new Container()
  private readonly lines = new Graphics()
  private readonly labels: Text[] = []
  constructor() {
    this.node.addChild(this.lines)
  }
  private label(i: number) {
    let text = this.labels[i]
    if (!text) {
      text = new Text({
        text: '',
        style: {
          fontFamily: 'monospace',
          fontSize: 11,
          fill: 0xfff6c8,
          stroke: { color: 0x0c1023, width: 3 },
        },
      })
      text.anchor.set(0, 0)
      this.labels.push(text)
      this.node.addChild(text)
    }
    text.visible = true
    return text
  }
  update(session: GameSession, alpha: number, zoom: number) {
    const g = this.lines.clear()
    for (const text of this.labels) text.visible = false
    this.node.visible = session.showCollisions
    if (!session.showCollisions) return
    const { arena, player } = session.world
    const world = { tick: arena.tick, players: arena.players }
    const px = 1 / zoom
    const shield = Math.max(0, player.protectedUntil - arena.tick) / simulationConfig.ticksPerSecond
    const rows: { d: number; own: Cell; host: Cell; rival: Cell }[] = []
    for (const shown of session.displayCells()) {
      const draw = session.positionOf(shown, alpha)
      const pose = session.authoritativePose(shown)
      g.circle(draw.x, draw.y, shown.radius).stroke({ color: 0x5dffb0, width: 2 * px })
      g.circle(pose.x, pose.y, shown.radius).stroke({ color: 0xffe066, width: px, alpha: 0.9 })
      const host: Cell = { ...shown, x: pose.x, y: pose.y }
      const range = shown.radius * 3 + 200
      for (const e of arena.index.query(
        pose.x - range,
        pose.y - range,
        pose.x + range,
        pose.y + range,
      )) {
        if (e.kind !== 'cell' || e.owner === player.id) continue
        rows.push({ d: Math.hypot(e.x - pose.x, e.y - pose.y), own: shown, host, rival: e })
      }
    }
    rows.sort((a, b) => a.d - b.d)
    rows.slice(0, maxRows).forEach(({ host, rival }, i) => {
      const shown = session.positionOf(rival, alpha)
      g.circle(shown.x, shown.y, rival.radius).stroke({ color: 0xff6b8b, width: 2 * px })
      g.circle(rival.x, rival.y, rival.radius).stroke({ color: 0xffa94d, width: px })
      const eat = absorptionVerdict(world, host, rival)
      const eaten = absorptionVerdict(world, rival, host)
      g.circle(host.x, host.y, Math.max(0, eat.reach)).stroke({
        color: eat.reason ? 0x8f9bd6 : 0x5dffb0,
        width: px,
        alpha: 0.6,
      })
      g.moveTo(host.x, host.y)
        .lineTo(rival.x, rival.y)
        .stroke({ color: eat.reason ? 0x8f9bd6 : 0x5dffb0, width: px })
      const rivalOwner = arena.players.get(rival.owner)
      const rivalShield =
        Math.max(0, (rivalOwner?.protectedUntil ?? 0) - arena.tick) /
        simulationConfig.ticksPerSecond
      const text = this.label(i)
      text.text = [
        'mass ×' + eat.ratio.toFixed(2) + ' (need ' + eat.requiredRatio.toFixed(2) + ')',
        'r ' + host.radius.toFixed(1) + ' vs ' + rival.radius.toFixed(1),
        'd ' + eat.distance.toFixed(1) + ' / reach ' + eat.reach.toFixed(1),
        'drawn gap ' +
          Math.hypot(shown.x - rival.x, shown.y - rival.y).toFixed(1) +
          ' · shields ' +
          shield.toFixed(1) +
          's / ' +
          rivalShield.toFixed(1) +
          's',
        'you eat: ' + (eat.reason ? reasons[eat.reason] : 'YES'),
        'they eat: ' + (eaten.reason ? reasons[eaten.reason] : 'YES'),
      ].join('\n')
      text.scale.set(px)
      text.position.set(shown.x + rival.radius + 6 * px, shown.y - rival.radius)
    })
  }
}
