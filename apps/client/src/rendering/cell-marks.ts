import { Container, Sprite, Text, Texture } from 'pixi.js'

const nameStyle = {
  fontFamily: 'system-ui, sans-serif',
  fontWeight: '700' as const,
  fontSize: 64,
  fill: 0xffffff,
  stroke: { color: 0x0c1023, width: 8, join: 'round' as const },
}
const emojiStyle = {
  fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  fontSize: 64,
}
/** On-screen pixels. A smaller body is too small to carry its name legibly. */
const minNamePx = 9,
  maxNamePx = 30,
  emojiPx = 30,
  logoPx = 18,
  popSeconds = 0.22,
  fadeSeconds = 0.35

/**
 * Per-body marks that sit in the label layer: the owner's name in the body's centre, its clan's
 * custom logo beside the label and its emoji reaction above. All are pooled with the body's view.
 */
export class CellMarks {
  readonly node = new Container()
  private readonly name = new Text({ text: '', style: nameStyle })
  private readonly emoji = new Text({ text: '', style: emojiStyle })
  private readonly logo = new Sprite()
  constructor() {
    this.name.anchor.set(0.5)
    this.emoji.anchor.set(0.5, 1)
    this.logo.anchor.set(1, 1)
    this.name.visible = this.emoji.visible = this.logo.visible = false
    this.node.addChild(this.name, this.emoji, this.logo)
  }
  hide() {
    this.name.visible = this.emoji.visible = this.logo.visible = false
  }
  /** Draws a custom clan logo with its bottom-right corner at (`right`, `bottom`). */
  setLogo(texture: Texture | undefined, right: number, bottom: number, zoom: number) {
    this.logo.visible = !!texture
    if (!texture) return
    if (this.logo.texture !== texture) this.logo.texture = texture
    this.logo.scale.set(logoPx / texture.width / zoom)
    this.logo.position.set(right, bottom)
  }
  /** Draws the owner's name across the body's centre, sized to the body and fitted to its width. */
  setName(name: string, x: number, y: number, radius: number, zoom: number, alpha: number) {
    const screenRadius = radius * zoom
    let px = Math.min(maxNamePx, screenRadius * 0.42)
    if (name && this.name.text !== name) this.name.text = name
    // The text measures at the style's font size; keep it inside the membrane.
    const width = (this.name.width / this.name.scale.x) * (px / nameStyle.fontSize)
    if (width > screenRadius * 1.7) px *= (screenRadius * 1.7) / width
    this.name.visible = !!name && px >= minNamePx
    if (!this.name.visible) return
    this.name.scale.set(px / nameStyle.fontSize / zoom)
    this.name.position.set(x, y)
    this.name.alpha = 0.92 * alpha
  }
  /**
   * Draws a reaction glyph above the body's label. `age` and `left` are seconds since it appeared
   * and until it ends; it pops in and fades out unless motion is reduced.
   */
  setReaction(
    glyph: string | undefined,
    x: number,
    top: number,
    zoom: number,
    age: number,
    left: number,
    reduced: boolean,
  ) {
    this.emoji.visible = !!glyph
    if (!glyph) return
    if (this.emoji.text !== glyph) this.emoji.text = glyph
    let scale = 1
    if (!reduced && age < popSeconds) {
      const t = age / popSeconds
      scale = 0.55 + 0.6 * Math.sin((t * Math.PI) / 2) - 0.15 * t * t
    }
    this.emoji.scale.set((scale * emojiPx) / emojiStyle.fontSize / zoom)
    this.emoji.position.set(x, top)
    this.emoji.alpha = reduced ? 1 : Math.max(0, Math.min(1, left / fadeSeconds))
  }
  destroy() {
    this.node.destroy({ children: true })
  }
}

/** Custom clan logos by upload ID. Each is fetched once; a failed fetch is not retried. */
export class ClanLogoTextures {
  private readonly cache = new Map<string, Texture | null>()
  private disposed = false
  get(id: string): Texture | undefined {
    const known = this.cache.get(id)
    if (known !== undefined) return known ?? undefined
    if (this.cache.size >= 256) return undefined
    this.cache.set(id, null)
    void fetch('/arena-net/social/clan-logo/' + id, { credentials: 'omit' })
      .then((r) =>
        r.ok && r.headers.get('content-type') === 'image/png' ? r.blob() : Promise.reject(),
      )
      .then((blob) => createImageBitmap(blob))
      .then((bitmap) => {
        if (this.disposed) bitmap.close()
        else this.cache.set(id, Texture.from(bitmap))
      })
      .catch(() => {})
    return undefined
  }
  destroy() {
    this.disposed = true
    for (const texture of this.cache.values()) texture?.destroy(true)
    this.cache.clear()
  }
}
