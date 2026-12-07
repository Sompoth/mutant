import {
  type ColorSource,
  Container,
  Graphics,
  MeshPlane,
  Rectangle,
  Sprite,
  Texture,
} from 'pixi.js'
import { graphicsPresets, type Quality } from '../game/preferences'

import { anatomy, type Morphology } from './atlas-layout'
export type { Morphology } from './atlas-layout'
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
    lancer: frame(0, evolved),
    bastion: frame(1, evolved),
    wisp: frame(2, evolved),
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

// The mesh topology and anatomical weights are identical for every specimen of a morphology.
const shapes = new Map<Morphology, Float32Array>()
function deformation(kind: Morphology, base: Float32Array) {
  const cached = shapes.get(kind)
  if (cached) return cached
  const data = new Float32Array((base.length / 2) * 5)
  for (let i = 0, j = 0; i < base.length; i += 2, j += 5) {
    const u = base[i]! / 512,
      y = base[i + 1]!,
      v = y / 512
    const fin =
      kind === 'titan'
        ? 0.35
        : kind === 'predator'
          ? 1 + 6 * Math.abs(v - 0.5)
          : kind === 'phantom'
            ? 1 + 4 * (1 - u)
            : kind === 'phage'
              ? 1
              : 1 + 2 * Math.max(0, 0.5 - u)
    const a = v * 6 + u * 2,
      b = u * 8 - v * 3
    data[j] = 2.9 * fin * Math.cos(a)
    data[j + 1] = 2.9 * fin * Math.sin(a)
    data[j + 2] = 4 * fin * Math.cos(b)
    data[j + 3] = 4 * fin * Math.sin(b)
    data[j + 4] =
      kind === 'phage'
        ? 0
        : (y - 246) *
          0.56 *
          Math.exp(-((u - anatomy[kind].eyeX) ** 2 / 0.012 + (v - 0.5) ** 2 / 0.035))
  }
  shapes.set(kind, data)
  return data
}

/** The mesh moves the membrane, fins and lens within a few percent of the hit radius. */
export class Organism {
  readonly node = new Container()
  private readonly tissue: MeshPlane | Sprite
  private readonly original: Float32Array | undefined
  private readonly weights: Float32Array | undefined
  private nextShape = 0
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
      this.weights = deformation(kind, this.original)
      this.tissue = plane
    } else this.tissue = new Sprite(texture)
    const shape = anatomy[kind]
    if (kind === 'lancer' || kind === 'bastion' || kind === 'wisp') {
      this.tissue.tint = { lancer: 0xffb85e, bastion: 0x77dec5, wisp: 0xcb9fff }[kind]
    }
    this.tissue.pivot.set(shape.centerX, shape.centerY)
    this.node.addChild(this.tissue)
  }
  reset(seed: number) {
    this.seed = seed
    this.visualRadius = this.angle = this.pulse = this.nextShape = 0
    this.node.scale.set(1)
    this.node.alpha = 1
    this.node.visible = true
  }
  /** Render diagnostics in world units, after smoothing, breathing and directional stretch. */
  membranePose() {
    const radius = anatomy[this.kind].radius
    return {
      x: this.node.x,
      y: this.node.y,
      radius: this.visualRadius,
      radiusX: radius * this.tissue.scale.x,
      radiusY: radius * this.tissue.scale.y,
      rotation: this.tissue.rotation,
    }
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
      !this.visualRadius || radius < this.visualRadius || reduced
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
    const profile =
      this.kind === 'lancer'
        ? 1.13
        : this.kind === 'bastion'
          ? 0.91
          : this.kind === 'wisp'
            ? 1.08
            : 1
    this.tissue.scale.set(
      scale * breath * (1 + stretch) * profile,
      scale / breath / (1 + stretch) / profile,
    )
    if (!(this.tissue instanceof MeshPlane) || !this.original) return
    const preset = graphicsPresets[quality]
    const deform = preset.deform && !reduced
    if (deform && this.wasDeformed && seconds + 0.001 < this.nextShape) return
    if (!deform && !this.wasDeformed) return
    const geometry = this.tissue.geometry,
      positions = geometry.positions,
      base = this.original
    if (!deform) positions.set(base)
    else {
      const blink = Math.max(0, Math.cos(seconds * 1.42 + this.seed)) ** 80
      const sinX = Math.sin(phase),
        cosX = Math.cos(phase)
      const sinY = Math.sin(phase * 0.87),
        cosY = Math.cos(phase * 0.87)
      const weights = this.weights!
      for (let i = 0, j = 0; i < positions.length; i += 2, j += 5) {
        positions[i] = base[i]! + sinX * weights[j]! + cosX * weights[j + 1]!
        positions[i + 1] =
          base[i + 1]! + sinY * weights[j + 2]! + cosY * weights[j + 3]! - blink * weights[j + 4]!
      }
      this.nextShape = seconds + 1 / preset.membraneHz
    }
    geometry.getBuffer('aPosition').update()
    this.wasDeformed = deform
  }
  destroy() {
    if (this.tissue instanceof MeshPlane) this.tissue.geometry.destroy()
    this.node.destroy({ children: true })
  }
}

/** Distinct silhouettes remain legible in monochrome. All markings share the field overlay batch. */
export function drawMutationMarks(
  g: Graphics,
  kind: Morphology,
  x: number,
  y: number,
  r: number,
  zoom: number,
) {
  if (kind === 'lancer') {
    for (const n of [-1, 1])
      g.moveTo(x - r * 0.48, y + n * r * 0.35)
        .lineTo(x + r * 0.2, y + n * r * 0.17)
        .lineTo(x + r * 0.65, y + n * r * 0.12)
    g.stroke({ color: 0xffce80, width: 2 / zoom, alpha: 0.88 })
  } else if (kind === 'bastion') {
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3 - Math.PI / 2
      g.arc(x, y, r * 0.8, a - 0.48, a + 0.48).stroke({
        color: 0xade1c8,
        width: 4 / zoom,
        alpha: 0.85,
      })
    }
  } else if (kind === 'wisp') {
    g.moveTo(x - r * 0.62, y - r * 0.36).quadraticCurveTo(
      x - r * 0.05,
      y + r * 0.4,
      x + r * 0.52,
      y - r * 0.3,
    )
    g.moveTo(x - r * 0.54, y - r * 0.13)
      .quadraticCurveTo(x + r * 0.05, y + r * 0.65, x + r * 0.65, y - r * 0.15)
      .stroke({ color: 0xe3cdff, width: 2 / zoom, alpha: 0.8 })
  }
}

/**
 * The membrane edge sits exactly on the collision circle, so the art's fins and wobble never
 * hide where a cell can eat or be eaten. A crisp rim marks the edge in every preset. Above the
 * lowest preset, a soft glow outside the rim and a light catch on the upper left read as a
 * glass membrane. `fade` scales every part, and includes the body's own opacity, so an edge
 * never reveals more than its body does.
 */
export function drawMembraneEdge(
  g: Graphics,
  x: number,
  y: number,
  r: number,
  zoom: number,
  color: ColorSource,
  fade: number,
  rich: boolean,
) {
  if (rich) g.circle(x, y, r + 2.5 / zoom).stroke({ color, width: 5 / zoom, alpha: 0.12 * fade })
  g.circle(x, y, r).stroke({ color, width: 1.6 / zoom, alpha: 0.78 * fade })
  if (rich && r * zoom > 14) {
    const inset = r - 3.5 / zoom
    g.moveTo(x + inset * Math.cos(-2.45), y + inset * Math.sin(-2.45))
      .arc(x, y, inset, -2.45, -1.55)
      .stroke({ color: 0xffffff, width: 2 / zoom, alpha: 0.32 * fade, cap: 'round' })
  }
}
