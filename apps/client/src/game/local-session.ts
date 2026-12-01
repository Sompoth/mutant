import { arenaConfig as rules, sandboxConfig as practice } from '@mutant-io/game-config'
import {
  createSandbox,
  controlWorldEvent,
  type EventControl,
  FixedStepClock,
  radiusForMass,
  type PlayerInput,
} from '@mutant-io/simulation'
import { GameSession } from './session'
export type { ControlMode, Action } from './session'
export class LocalSession extends GameSession {
  private inputs = new Map<number, PlayerInput>()
  constructor() {
    super(createSandbox())
  }
  protected advance(input: PlayerInput) {
    const { arena, player } = this.world
    this.inputs.set(player.id, input)
    arena.step(this.inputs)
    for (const e of arena.events) this.dispatch(e)
    const failure = arena.actionFailures.get(player.id)
    if (failure) this.actionNotice(failure)
    if (player.diedAt === arena.tick) this.stop()
  }
  override eventControl(command: EventControl) {
    if (import.meta.env.DEV)
      this.notify(controlWorldEvent(this.world.arena, this.world.player, command))
  }
  override respawn() {
    this.stop()
    if (this.world.arena.respawn(this.world.player.id)) {
      this.snapCamera = true
      this.message = ''
      this.signalSpawn()
    } else this.message = 'No clear spawn location. Try again.'
    this.publish()
  }
  reset(seed: number) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      return this.notify('Use a whole seed from 0 to 4294967295.')
    this.stop()
    this.world = createSandbox(seed)
    this.inputs.clear()
    this.clock = new FixedStepClock()
    this.snapCamera = true
    this.clearTiming()
    this.clearNotice()
    this.signalSpawn()
    this.notify('Seeded arena reset.')
  }
  setMass(total: number) {
    if (
      total > practice.maxToolMass ||
      !this.world.arena.setPlayerMass(this.world.player.id, total)
    ) {
      return this.notify(
        'Use a mass between 1 and ' + practice.maxToolMass + ' for a living specimen.',
      )
    }
    this.notify('Mass set.')
  }
  toggleOverlay(kind: 'bounds' | 'buckets') {
    if (kind === 'bounds') this.showBounds = !this.showBounds
    else this.showBuckets = !this.showBuckets
    this.publish()
  }
  spawn(kind: 'food' | 'prey' | 'threat' | 'hazard') {
    const { player, arena } = this.world
    if (!player.cells.size) return this.notify('Respawn to place specimens.')
    const lead = [...player.cells][0]!
    const mass = kind === 'prey' ? practice.preyMass : practice.threatMass
    const radius =
      kind === 'food'
        ? rules.foodRadius
        : kind === 'hazard'
          ? rules.hazardRadius
          : radiusForMass(mass)
    const gap = lead.radius + radius + practice.toolSpawnGap
    const at = { x: lead.x + player.aim.x * gap, y: lead.y + player.aim.y * gap }
    if (kind === 'food') {
      for (let i = 0; i < practice.toolFoodCount; i++)
        arena.addFood({
          x: at.x + (arena.random() - 0.5) * practice.toolSpawnGap,
          y: at.y + (arena.random() - 0.5) * practice.toolSpawnGap,
        })
    } else if (kind === 'hazard') arena.addHazard(at)
    else arena.addPlayer(at, mass)
    this.notify(
      kind === 'food'
        ? 'Food placed ahead.'
        : kind === 'hazard'
          ? 'Hazard placed ahead.'
          : 'Dummy placed ahead.',
    )
  }
}
