import type { Species } from '@mutant-io/game-config'
import { Container, MeshPlane, Rectangle, Sprite, Texture } from 'pixi.js'
import { graphicsPresets, type Quality } from '../game/preferences'

export type Morphology = 'protoform' | 'vesicle' | 'phage' | Species
const anatomy = {
  predator: { slot: 0, centerX: 292, centerY: 248, radius: 210, eyeX: 0.88 },
  titan: { slot: 1, centerX: 255, centerY: 252, radius: 203, eyeX: 0.5 },
  phantom: { slot: 2, centerX: 294, centerY: 253, radius: 212, eyeX: 0.85 },
  protoform: { slot: 0, centerX: 313, centerY: 248, radius: 181, eyeX: 0.87 },
  vesicle: { slot: 1, centerX: 292, centerY: 252, radius: 178, eyeX: 0.82 },
  spiky: { slot: 2, centerX: 255, centerY: 248, radius: 222, eyeX: 0 },
  phage: { slot: 2, centerX: 255, centerY: 248, radius: 222, eyeX: 0 },
}
function loadImage(url: string) {
  const bitmap = new Image()
  bitmap.src = url
  return bitmap.decode().then(() => bitmap)
}
let images: Promise<[HTMLImageElement, HTMLImageElement, HTMLImageElement]> | undefined

/** HTML image data is reusable. Each mounted renderer owns its GPU resources. */
export async function loadFieldArt() {
  images ??= Promise.all([
    loadImage('/biome/specimens.webp'),
    loadImage('/biome/primordial-basin.webp'),
    loadImage('/biome/evolutions.webp'),
  ]).catch((error) => {
    images = undefined
    throw error
  })
  const [sheet, background, evolvedSheet] = await images
  const atlas = Texture.from(sheet, true),
    plate = Texture.from(background, true)
  const evolved = Texture.from(evolvedSheet, true)
  for (const texture of [atlas, evolved]) {
    texture.source.autoGenerateMipmaps = true
    texture.source.mipmapFilter = 'linear'
  }
  const frame = (slot: number, texture = atlas) =>
    new Texture({ source: texture.source, frame: new Rectangle(slot * 512, 0, 512, 512) })
  const textures = {
    predator: frame(anatomy.predator.slot, evolved),
    titan: frame(anatomy.titan.slot, evolved),
    phantom: frame(anatomy.phantom.slot, evolved),
    protoform: frame(anatomy.protoform.slot),
    vesicle: frame(anatomy.vesicle.slot),
    spiky: frame(anatomy.spiky.slot),
    phage: frame(anatomy.phage.slot),
  }
  return {
    textures,
    plate,
    dispose() {
      Object.values(textures).forEach((t) => t.destroy())
      atlas.destroy(true)
      evolved.destroy(true)
      plate.destroy(true)
    },
  }
}
export type FieldArt = Awaited<ReturnType<typeof loadFieldArt>>

/** The mesh moves the membrane, fins and lens within a few percent of the hit radius. */
export class Organism {
  readonly node = new Container()
  private readonly tissue: MeshPlane | Sprite
  private readonly original: Float32Array | undefined
  private visualRadius = 0
  private angle = 0
  private pulse = 0
  private wasDeformed = false
  constructor(
    private kind: Morphology,
    art: FieldArt,
    mesh: boolean,
    private seed: number,
  ) {
    const texture = art.textures[kind]
    if (mesh) {
      const plane = new MeshPlane({ texture, verticesX: 9, verticesY: 9 })
      this.original = plane.geometry.positions.slice()
      this.tissue = plane
    } else this.tissue = new Sprite(texture)
    const shape = anatomy[kind]
    this.tissue.pivot.set(shape.centerX, shape.centerY)
    this.node.addChild(this.tissue)
  }
  kick(amount: number) {
    this.pulse = Math.max(this.pulse, amount)
  }
  pose(
    radius: number,
    vx: number,
    vy: number,
    seconds: number,
    dt: number,
    quality: Quality,
    reduced: boolean,
  ) {
    const shape = anatomy[this.kind],
      speed = Math.hypot(vx, vy)
    const blend = 1 - Math.exp(-dt * 12)
    this.visualRadius =
      !this.visualRadius || reduced
        ? radius
        : Math.max(
            0.7 * radius,
            Math.min(radius * 1.4, this.visualRadius + (radius - this.visualRadius) * blend),
          )
    if (speed > 4 && this.kind !== 'phage') {
      const diff = Math.atan2(vy, vx) - this.angle
      this.angle += Math.atan2(Math.sin(diff), Math.cos(diff)) * (reduced ? 1 : blend)
    }
    const frequency = this.kind === 'phantom' ? 3.6 : this.kind === 'titan' ? 1.5 : 2.4
    const phase = seconds * frequency + this.seed * 1.17
    this.pulse *= Math.exp(-dt * 9)
    const stretch = reduced ? 0 : Math.min(speed / 320, 1) * 0.055 + this.pulse
    const breath = reduced ? 1 : 1 + 0.012 * Math.sin(phase)
    const scale = this.visualRadius / shape.radius
    this.tissue.rotation = this.angle
    this.tissue.scale.set(scale * breath * (1 + stretch), scale / breath / (1 + stretch))
    if (!(this.tissue instanceof MeshPlane) || !this.original) return
    const deform = graphicsPresets[quality].deform && !reduced
    if (!deform && !this.wasDeformed) return
    const geometry = this.tissue.geometry,
      positions = geometry.positions,
      base = this.original
    if (!deform) positions.set(base)
    else {
      const blink = Math.max(0, Math.cos(seconds * 1.42 + this.seed)) ** 80
      for (let i = 0; i < positions.length; i += 2) {
        const x = base[i]!,
          y = base[i + 1]!,
          u = x / 512,
          v = y / 512
        const fin =
          this.kind === 'titan'
            ? 0.35
            : this.kind === 'predator'
              ? 1 + 6 * Math.abs(v - 0.5)
              : this.kind === 'phantom'
                ? 1 + 4 * (1 - u)
                : this.kind === 'phage'
                  ? 1
                  : 1 + 2 * Math.max(0, 0.5 - u)
        positions[i] = x + Math.sin(phase + v * 6 + u * 2) * 2.9 * fin
        const lens =
          this.kind === 'phage'
            ? 0
            : Math.exp(-((u - shape.eyeX) ** 2 / 0.012 + (v - 0.5) ** 2 / 0.035))
        positions[i + 1] =
          y + Math.sin(phase * 0.87 + u * 8 - v * 3) * 4 * fin - (y - 246) * lens * blink * 0.56
      }
    }
    geometry.getBuffer('aPosition').update()
    this.wasDeformed = deform
  }
  destroy() {
    if (this.tissue instanceof MeshPlane) this.tissue.geometry.destroy()
    this.node.destroy({ children: true })
  }
}
