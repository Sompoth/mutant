import { Container, Rectangle, Sprite, Text, Texture } from 'pixi.js'

const scale = 2,
  tileWidth = 12,
  tileHeight = 16
const style = {
  fontFamily: 'monospace',
  fontSize: 11,
  letterSpacing: 0.7,
  fill: 0xffffff,
  stroke: { color: 0x0c1023, width: 2 },
}

/** Ten changing digits share a single texture. Each stable name is one shaped Pixi text. */
export function makeLabelArt() {
  const canvas = document.createElement('canvas')
  canvas.width = 10 * tileWidth * scale
  canvas.height = tileHeight * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  ctx.font = '11px monospace'
  ctx.lineWidth = 2
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#0c1023'
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  const advance = ctx.measureText('0').width + style.letterSpacing
  for (let digit = 0; digit < 10; digit++) {
    const x = (digit + 0.5) * tileWidth
    ctx.strokeText(String(digit), x, 12)
    ctx.fillText(String(digit), x, 12)
  }
  const atlas = Texture.from(canvas, true)
  const digits = Array.from(
    { length: 10 },
    (_, i) =>
      new Texture({
        source: atlas.source,
        frame: new Rectangle(i * tileWidth * scale, 0, tileWidth * scale, tileHeight * scale),
      }),
  )
  return {
    advance,
    digits,
    dispose() {
      for (const digit of digits) digit.destroy()
      atlas.destroy(true)
    },
  }
}

export class SpecimenLabel {
  readonly node = new Container()
  private readonly prefix = new Text({ text: '', style })
  private readonly glyphs: Sprite[] = []
  private name?: string
  private nameWidth = 0
  private mass = -1
  constructor(private readonly art: ReturnType<typeof makeLabelArt>) {
    this.prefix.anchor.set(0, 1)
    this.node.addChild(this.prefix)
  }
  set(name: string, value: number, ink: number) {
    this.node.tint = ink
    if (name === this.name && value === this.mass) return
    const { advance } = this.art
    if (name !== this.name) {
      this.name = name
      this.prefix.text = name.trimEnd()
      this.prefix.visible = !!this.prefix.text
      this.nameWidth = this.prefix.visible
        ? this.prefix.width + (name.length - this.prefix.text.length) * advance
        : 0
    }
    this.mass = value
    const text = String(value)
    const start = -(this.nameWidth + text.length * advance) / 2
    this.prefix.x = start
    for (let i = 0; i < text.length; i++) {
      let sprite = this.glyphs[i]
      if (!sprite) {
        sprite = new Sprite()
        sprite.anchor.set(0.5, 1)
        sprite.scale.set(1 / scale)
        this.node.addChild(sprite)
        this.glyphs.push(sprite)
      }
      sprite.visible = true
      sprite.texture = this.art.digits[text.charCodeAt(i) - 48]!
      sprite.x = start + this.nameWidth + (i + 0.5) * advance
    }
    for (let i = text.length; i < this.glyphs.length; i++) this.glyphs[i]!.visible = false
  }
}
