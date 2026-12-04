import { simulationConfig } from '@mutant-io/game-config'
import { absorptionVerdict, type Cell, type AbsorptionVerdict } from '@mutant-io/simulation'
import { Graphics } from 'pixi.js'
import type { GameSession } from '../game/session'

const maxRows = 6
const reasons: Record<NonNullable<AbsorptionVerdict['reason']>, string> = {
  'attacker-phased': 'attacker phased',
  'same-owner': 'same owner',
  'attacker-protected': 'attacker spawn shield',
  'target-protected': 'target spawn shield',
  'attacker-defending': 'attacker ability blocks duels',
  'target-defending': 'target ability blocks duels',
  'target-phased': 'target phased',
  'mass-ratio': 'mass ratio too low',
  'owner-grace': 'own pellet grace',
  distance: 'not covered enough',
  'world-fit': 'merged disc too large',
}

/**
 * Development-only absorption inspector. Solid rings are drawn poses; thin rings are the host's
 * latest poses. The HUD shows the selected pair's shared-rule verdict in both directions.
 */
export class CollisionOverlay {
  readonly node = new Graphics()
  update(session: GameSession, alpha: number, zoom: number) {
    const g = this.node.clear()
    this.node.visible = session.showCollisions
    if (!session.showCollisions) return
    const { arena, player } = session.world
    const world = {
      tick: arena.tick,
      maxCellMass: arena.maxCellMass,
      players: { get: (id: number) => session.duelOwner(id) },
    }
    const px = 1 / zoom
    const rows: { d: number; own: Cell; host: Cell; rival: Cell; indexed: boolean }[] = []
    let provisional = 0
    for (const owned of session.displayCells()) {
      const own = session.visualBody(owned) as Cell
      const draw = session.positionOf(own, alpha),
        host = session.authoritativeCell(owned)
      g.circle(draw.x, draw.y, own.radius).stroke({ color: 0x5dffb0, width: 2 * px })
      if (!host) {
        provisional++
        continue
      }
      g.circle(host.x, host.y, host.radius).stroke({ color: 0xffe066, width: px })
      const range = host.radius * 3 + 200
      const indexed = arena.index.query(
        host.x - host.radius,
        host.y - host.radius,
        host.x + host.radius,
        host.y + host.radius,
      )
      for (const e of arena.index.query(
        host.x - range,
        host.y - range,
        host.x + range,
        host.y + range,
      )) {
        if (e.kind !== 'cell' || e.owner === player.id || arena.teammates(player.id, e.owner))
          continue
        rows.push({
          d: Math.hypot(e.x - host.x, e.y - host.y),
          own,
          host,
          rival: e,
          indexed: indexed.includes(e),
        })
      }
    }
    const fmt = (n: number) => n.toFixed(1)
    const timers = (cell: Cell) => {
      const owner = session.duelOwner(cell.owner)
      const left = (until: number) =>
        fmt(Math.max(0, until - arena.tick) / simulationConfig.ticksPerSecond) + 's'
      const shield =
        session.network && cell.owner !== player.id
          ? session.guards.has(cell.owner)
            ? 'active'
            : 'off'
          : left(owner?.protectedUntil ?? 0)
      return (
        'shield ' +
        shield +
        ' · ' +
        (owner?.species ?? 'base') +
        ' ' +
        left(owner?.abilityUntil ?? 0)
      )
    }
    rows.sort((a, b) => a.d - b.d || a.host.id - b.host.id || a.rival.id - b.rival.id)
    const contact = session.collisionContact
    contact.count = Math.min(rows.length, maxRows)
    if (!contact.count) {
      contact.report = 'No rival pair in range.'
      return
    }
    const selected = contact.cursor % contact.count
    rows.slice(0, contact.count).forEach(({ own, host, rival, indexed }, i) => {
      const shown = session.positionOf(rival, alpha),
        self = session.positionOf(own, alpha)
      g.circle(shown.x, shown.y, rival.radius).stroke({ color: 0xff6b8b, width: 2 * px })
      g.circle(rival.x, rival.y, rival.radius).stroke({ color: 0xffa94d, width: px })
      if (i !== selected) return
      const eat = absorptionVerdict(world, host, rival),
        reverse = absorptionVerdict(world, rival, host)
      const drawn = absorptionVerdict(world, { ...own, ...self }, rival, shown)
      g.circle(host.x, host.y, Math.max(0, eat.reach)).stroke({
        color: 0x8f9bd6,
        width: px,
        alpha: 0.6,
      })
      g.moveTo(host.x, host.y)
        .lineTo(rival.x, rival.y)
        .stroke({ color: 0xffe066, width: 2 * px })
      contact.report = [
        `Contact ${i + 1}/${contact.count} · #${host.id} → #${rival.id}`,
        'You · ' + (eat.reason ? reasons[eat.reason] : 'eligible'),
        'Rival · ' + (reverse.reason ? reasons[reverse.reason] : 'eligible'),
        `Host tick ${arena.tick} · endpoint hash ${indexed ? 'in' : 'out'}`,
        `Drawn center / reach ${fmt(drawn.distance)} / ${fmt(drawn.reach)}`,
        `Host center / reach  ${fmt(eat.distance)} / ${fmt(eat.reach)}`,
        `Owner / rival clock  ${fmt(session.presentationTick(own))} / ${fmt(session.presentationTick(rival))}`,
        `Cell masses          ${fmt(host.mass)} / ${fmt(rival.mass)}`,
        `Ratio / required     ${eat.ratio.toFixed(2)} / ${eat.requiredRatio.toFixed(2)}`,
        `Host radii           ${fmt(host.radius)} / ${fmt(rival.radius)}`,
        `Drawn owner radius   ${fmt(own.radius)} · pending ${provisional}`,
        `Draw offsets         ${fmt(Math.hypot(self.x - host.x, self.y - host.y))} / ${fmt(Math.hypot(shown.x - rival.x, shown.y - rival.y))}`,
        'You · ' + timers(host),
        'Rival · ' + timers(rival),
      ].join('\n')
    })
  }
}
