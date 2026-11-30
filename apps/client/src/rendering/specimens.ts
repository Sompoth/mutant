// Original microscopy artwork, baked once into transparent sprite textures.
// All coordinates here describe the observation illustration in texture pixels.
export type Morphology = 'protoform' | 'vesicle' | 'phage'

const TAU = Math.PI * 2
const size = 512
const center = size / 2
const membraneRadius = 163

export function specimenWidth(kind: Morphology, radius: number) {
  const proportion = kind === 'phage' ? 0.77 : kind === 'vesicle' ? 0.86 : 1
  return (radius * size) / (membraneRadius * proportion)
}

export function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

const palettes = {
  protoform: { bright: '93,255,213', medium: '22,189,159', deep: '#073c39' },
  vesicle: { bright: '202,163,255', medium: '143,78,221', deep: '#322247' },
  phage: { bright: '255,202,106', medium: '231,145,49', deep: '#583717' },
}

function radiusAt(theta: number, kind: Morphology) {
  const fine = 0.016 * Math.sin(17 * theta) + 0.013 * Math.cos(23 * theta + 0.6)
  switch (kind) {
    case 'protoform':
      return (
        membraneRadius *
        (1 +
          fine +
          0.126 * Math.cos(5 * theta + 1.4) +
          0.13 * Math.sin(3 * theta - 0.5) +
          0.055 * Math.cos(7 * theta + 0.25))
      )
    case 'vesicle':
      return (
        membraneRadius *
        (0.86 + fine + 0.16 * Math.cos(2 * theta - 1.2) + 0.08 * Math.cos(3 * theta))
      )
    case 'phage':
      return (
        membraneRadius * (0.77 + fine + 0.045 * Math.cos(7 * theta) + 0.049 * Math.sin(11 * theta))
      )
  }
}

function edge(context: CanvasRenderingContext2D, kind: Morphology, scale: number, wave = 0) {
  context.beginPath()
  for (let i = 0; i <= 400; i++) {
    const a = (i / 400) * TAU
    const r = radiusAt(a, kind) * scale + wave * Math.sin(13 * a + scale * 33)
    const x = r * Math.cos(a)
    const y = r * Math.sin(a)
    if (i === 0) context.moveTo(x, y)
    else context.lineTo(x, y)
  }
  context.closePath()
}

function organelle(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  bright: string,
  medium: string,
  seed: number,
) {
  context.save()
  context.translate(x, y)
  context.rotate(seed)
  context.scale(1.08, 0.83)
  const halo = context.createRadialGradient(0, 0, 0, 0, 0, r * 1.75)
  halo.addColorStop(0.28, `rgba(${medium},.30)`)
  halo.addColorStop(0.7, `rgba(${medium},.19)`)
  halo.addColorStop(1, `rgba(${medium},0)`)
  context.fillStyle = halo
  context.fillRect(-2 * r, -2 * r, 4 * r, 4 * r)
  const core = context.createRadialGradient(-r * 0.38, -r * 0.35, 0, 0, 0, r)
  core.addColorStop(0, `rgba(${bright},.65)`)
  core.addColorStop(0.26, `rgba(${medium},.9)`)
  core.addColorStop(0.63, `rgba(${medium},.52)`)
  core.addColorStop(0.82, 'rgba(8,26,31,.75)')
  core.addColorStop(1, `rgba(${bright},.77)`)
  for (let layer = 0; layer < 4; layer++) {
    context.beginPath()
    for (let i = 0; i <= 70; i++) {
      const a = (i * TAU) / 70
      const d =
        r * (1 + 0.13 * layer + 0.05 * Math.sin(a * 5 + seed) + 0.065 * Math.cos(a * 3 + seed))
      const px = d * Math.cos(a),
        py = d * Math.sin(a)
      if (i === 0) context.moveTo(px, py)
      else context.lineTo(px, py)
    }
    context.closePath()
    if (layer === 0) {
      context.fillStyle = core
      context.fill()
    }
    context.strokeStyle = `rgba(${bright},${0.55 / (layer + 1)})`
    context.lineWidth = layer === 0 ? 1.8 : 1
    context.stroke()
  }
  context.restore()
}

export function makeSpecimen(kind: Morphology) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  const random = seededRandom({ protoform: 725, vesicle: 53, phage: 618 }[kind])
  const { bright, medium, deep } = palettes[kind]
  ctx.translate(center, center)

  // Concentric low-opacity strokes accumulate into a localized outer glow.
  for (let width = 68; width >= 5; width -= 4) {
    edge(ctx, kind, 1)
    ctx.lineWidth = width
    ctx.strokeStyle = `rgba(${medium},${0.008 + 0.06 * (1 - width / 68) ** 4})`
    ctx.stroke()
  }
  if (kind === 'phage') {
    for (let i = 0; i < 132; i++) {
      const a = (i / 132) * TAU + random() * 0.022
      const r = radiusAt(a, kind) - 2
      const length = 5 + 28 * random()
      ctx.beginPath()
      ctx.moveTo(r * Math.cos(a), r * Math.sin(a))
      ctx.quadraticCurveTo(
        (r + length * 0.6) * Math.cos(a + 0.012),
        (r + length * 0.6) * Math.sin(a + 0.012),
        (r + length) * Math.cos(a - 0.013),
        (r + length) * Math.sin(a - 0.013),
      )
      ctx.strokeStyle = `rgba(${bright},${0.21 + 0.6 * random()})`
      ctx.lineWidth = 1.1 + 1.1 * random()
      ctx.stroke()
    }
  }
  edge(ctx, kind, 1)
  ctx.fillStyle = deep
  ctx.fill()
  ctx.save()
  ctx.clip()
  const interior = ctx.createRadialGradient(-50, -55, 4, 12, 8, 200)
  interior.addColorStop(0, `rgba(${bright},.40)`)
  interior.addColorStop(0.34, `rgba(${medium},.42)`)
  interior.addColorStop(0.68, 'rgba(6,18,25,.15)')
  interior.addColorStop(1, `rgba(${bright},.50)`)
  ctx.fillStyle = interior
  ctx.fillRect(-center, -center, size, size)
  // Interlaced fibrils and granules form a granular, translucent cytoplasm.
  for (let i = 0; i < 580; i++) {
    const x = (random() - 0.5) * 400,
      y = (random() - 0.5) * 400
    const length = 4 + random() * 20
    const angle = Math.sin(x / 64) * 2 + Math.cos(y / 48) * 1.3 + random() * 0.5
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(
      x + length * Math.cos(angle + 0.4),
      y + length * Math.sin(angle + 0.4),
      x + 2 * length * Math.cos(angle),
      y + 2 * length * Math.sin(angle),
    )
    ctx.strokeStyle = `rgba(${bright},${0.035 + random() * 0.16})`
    ctx.lineWidth = 0.7 + random() * 1.6
    ctx.stroke()
  }
  for (let i = 0; i < 4700; i++) {
    const x = (random() - 0.5) * 420,
      y = (random() - 0.5) * 420
    const r = 0.35 + random() ** 2 * 1.9
    ctx.beginPath()
    ctx.arc(x, y, r, 0, TAU)
    ctx.fillStyle =
      random() > 0.25 ? `rgba(${bright},${0.05 + random() * 0.32})` : 'rgba(1,14,21,.35)'
    ctx.fill()
  }
  for (let i = 0; i < 37; i++) {
    const angle = random() * TAU,
      d = Math.sqrt(random()) * radiusAt(angle, kind) * 0.82
    organelle(
      ctx,
      d * Math.cos(angle),
      d * Math.sin(angle),
      2.2 + random() ** 2 * 8.8,
      bright,
      medium,
      random() * TAU,
    )
  }
  if (kind === 'protoform') {
    organelle(ctx, -36, -18, 41, bright, medium, 0.4)
    organelle(ctx, 61, 56, 22, bright, medium, -1.1)
    organelle(ctx, 74, -66, 13, bright, medium, 1)
  } else if (kind === 'vesicle') {
    organelle(ctx, -42, -40, 38, bright, medium, 0.7)
    organelle(ctx, 45, 45, 33, bright, medium, 0.2)
  } else {
    organelle(ctx, 3, -2, 54, bright, medium, -0.4)
  }
  ctx.restore()
  for (let i = 0; i < 9; i++) {
    edge(ctx, kind, 1 - i * 0.013, i * 0.34)
    ctx.strokeStyle = `rgba(${bright},${i === 0 ? 0.96 : 0.44 / (i * 0.5 + 1)})`
    ctx.lineWidth = i === 0 ? 3.4 : 1.6
    ctx.stroke()
  }
  for (let i = 0; i < 1150; i++) {
    const a = random() * TAU,
      r = radiusAt(a, kind) * (0.91 + random() * 0.1)
    ctx.fillStyle = `rgba(${bright},${random() * 0.65})`
    ctx.fillRect(r * Math.cos(a), r * Math.sin(a), 1.3, 1.6)
  }
  return canvas
}
