import {
  counterToolIds,
  formColors,
  isCounterTool,
  speciesChoices,
  speciesRules,
  type ArenaPickup,
} from '@mutant-io/game-config'
import { Container, Rectangle, Sprite, Texture } from 'pixi.js'
import { graphicsPresets, type PresentationSettings } from '../game/preferences'
import { regionAt } from '../game/arena-hud'

const pickupPaths = {
  dash: 'M-9 11L-1 1H-8L7 -12L2 -2H10Z',
  shield: 'M0 -12L11 -8V0Q9 8 0 13Q-9 8 -11 0V-8Z',
  spikes: 'M0 -12L4 -4L13 -5L7 2L10 11L1 7L-8 12L-6 3L-13 -3L-4 -4Z',
  phase: 'M-12 0Q0 -14 12 0Q0 14 -12 0ZM-3 0A3 3 0 1 0 3 0A3 3 0 1 0 -3 0',
  disruptor: 'M-10 10L9 -9M0 -9H10V1',
  dust: 'M-8 1A2 2 0 1 0 -4 1A2 2 0 1 0 -8 1M3 -7A2 2 0 1 0 7 -7A2 2 0 1 0 3 -7M3 8A2 2 0 1 0 7 8A2 2 0 1 0 3 8',
  wave: 'M-11 -4Q0 -15 11 -4M-11 3Q0 -8 11 3M-11 10Q0 -1 11 10',
}
const toolColors = { disruptor: 0x67dfff, dust: 0xd9a5ff, wave: 0x86f4cc }
function paintPickup(ctx: CanvasRenderingContext2D, id: ArenaPickup) {
  const tool = isCounterTool(id)
  const color = '#' + (tool ? toolColors[id] : formColors[id]).toString(16).padStart(6, '0')
  const frame = new Path2D(
    tool ? 'M-19 -10L0 -21L19 -10V10L0 21L-19 10Z' : 'M0 -23L22 0L0 23L-22 0Z',
  )
  ctx.fillStyle = '#162b39'
  ctx.fill(frame)
  ctx.strokeStyle = color
  ctx.lineWidth = 3
  ctx.stroke(frame)
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.strokeStyle = '#f2ffff'
  ctx.lineWidth = 2.8
  ctx.stroke(new Path2D(pickupPaths[tool ? id : speciesRules[id].ability.effect]))
}

/** One tiny texture sheet batches food, physical ejecta and optical effects. */
export function makeLightArt() {
  const tile = 64,
    pickupIds = [...speciesChoices, ...counterToolIds],
    tileCount = 6 + pickupIds.length,
    canvas = document.createElement('canvas')
  canvas.width = tile * tileCount
  canvas.height = tile
  const ctx = canvas.getContext('2d')!
  for (let i = 0; i < tileCount; i++) {
    ctx.save()
    ctx.translate(tile * i + 32, 32)
    const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, 29)
    const rgb = i === 5 ? '255,196,80' : '255,255,255'
    halo.addColorStop(0, 'rgba(' + rgb + ',.68)')
    halo.addColorStop(0.34, 'rgba(' + rgb + ',.28)')
    halo.addColorStop(1, 'rgba(' + rgb + ',0)')
    ctx.fillStyle = halo
    ctx.fillRect(-32, -32, 64, 64)
    ctx.beginPath()
    if (i === 0 || i === 5) {
      ctx.ellipse(0, 0, 12, 9, -0.65, 0, Math.PI * 2)
      ctx.fillStyle = i === 5 ? '#ffc450' : '#fff'
      ctx.fill()
      if (i === 5) {
        ctx.beginPath()
        ctx.moveTo(0, -19)
        ctx.lineTo(13, 0)
        ctx.lineTo(0, 19)
        ctx.lineTo(-13, 0)
        ctx.closePath()
        ctx.fillStyle = '#ffdf81'
        ctx.strokeStyle = '#fff0c0'
        ctx.lineWidth = 2
        ctx.fill()
        ctx.stroke()
      }
    }
    if (i === 1) {
      ctx.moveTo(0, -16)
      ctx.lineTo(14, 0)
      ctx.lineTo(0, 16)
      ctx.lineTo(-14, 0)
      ctx.closePath()
      ctx.fillStyle = '#fff'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(0, 0, 5, 0, Math.PI * 2)
      ctx.fillStyle = '#92713b'
      ctx.fill()
    }
    if (i === 2) {
      ctx.arc(0, 0, 24, 0, Math.PI * 2)
      ctx.lineWidth = 2
      ctx.strokeStyle = '#fff'
      ctx.stroke()
    }
    if (i === 3) {
      ctx.ellipse(0, 0, 17, 4, -0.5, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(255,255,255,.65)'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    if (i >= 6) paintPickup(ctx, pickupIds[i - 6]!)
    ctx.restore()
  }
  const atlas = Texture.from(canvas, true)
  const tiles = Array.from(
    { length: tileCount },
    (_, i) => new Texture({ source: atlas.source, frame: new Rectangle(i * tile, 0, tile, tile) }),
  )
  return {
    food: tiles[0]!,
    pellet: tiles[1]!,
    ring: tiles[2]!,
    mote: tiles[3]!,
    haze: tiles[4]!,
    gold: tiles[5]!,
    pickups: new Map(pickupIds.map((id, i) => [id, tiles[i + 6]!])),
    dispose() {
      tiles.forEach((t) => t.destroy())
      atlas.destroy(true)
    },
  }
}
export type LightArt = ReturnType<typeof makeLightArt>
const wrap = (value: number, span: number) => ((value % span) + span) % span

export class Atmosphere {
  readonly node = new Container()
  private plate: Sprite
  private motes: Sprite[] = []
  constructor(texture: Texture, lights: LightArt) {
    this.plate = new Sprite(texture)
    this.plate.anchor.set(0.5)
    this.node.addChild(this.plate)
    for (let i = 0; i < graphicsPresets.ultra.motes; i++) {
      const mote = new Sprite(i % 3 === 0 ? lights.mote : lights.food)
      mote.anchor.set(0.5)
      mote.tint = i % 2 ? 0x73dacc : 0xa19adb
      mote.alpha = 0.14 + (i % 5) * 0.042
      mote.width = mote.height = i % 3 === 0 ? 14 + (i % 11) : 3 + (i % 5)
      this.node.addChild(mote)
      this.motes.push(mote)
    }
  }
  update(w: number, h: number, x: number, y: number, time: number, settings: PresentationSettings) {
    const quiet = settings.reduced,
      preset = graphicsPresets[settings.get().quality]
    const px = quiet ? 0 : Math.sin(x / 900) * w * 0.023,
      py = quiet ? 0 : Math.sin(y / 950) * h * 0.027
    const scale = Math.max(w / this.plate.texture.width, h / this.plate.texture.height) * 1.08
    this.plate.scale.set(scale)
    const portraitOffset = w < h ? (this.plate.width - w) * 0.27 : 0
    this.plate.position.set(w / 2 - px + portraitOffset, h / 2 - py)
    const region = regionAt(x, y)
    this.plate.tint =
      region === 'Glass Shoals' ? 0xa2f1ed : region === 'Violet Shelf' ? 0xe3bcff : 0xe4eaff
    for (let i = 0; i < this.motes.length; i++) {
      const mote = this.motes[i]!
      mote.visible = i < preset.motes
      if (!mote.visible) continue
      const depth = 0.09 + (i % 4) * 0.043
      const drift = quiet ? 0 : time
      mote.position.set(
        wrap(i * 173.29 + (quiet ? 0 : -x * depth) + drift * (4 + (i % 5)), w + 24) - 12,
        wrap(i * 109.73 + (quiet ? 0 : -y * depth) + Math.sin(drift * 0.25 + i) * 9, h + 24) - 12,
      )
      mote.rotation = i + drift * 0.035
    }
  }
}
