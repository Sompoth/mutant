import { clanRules } from '@mutant-io/game-config'

/** Downscales a chosen image onto a square canvas and returns it as base64 PNG. */
export async function logoPng(file: File) {
  const bitmap = await createImageBitmap(file)
  const size = clanRules.customLogoSize,
    canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  // Cover the square from the image's centre.
  const scale = Math.max(size / bitmap.width, size / bitmap.height)
  const w = bitmap.width * scale,
    h = bitmap.height * scale
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h)
  bitmap.close()
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
  if (!blob || blob.size > clanRules.customLogoMaxBytes)
    throw Error('That image is too detailed. Try a simpler logo.')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}
