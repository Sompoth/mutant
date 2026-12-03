import { createHash, X509Certificate } from 'node:crypto'
import { connect } from 'node:tls'

/** Trust only the rehearsal leaf validated by Node against the supplied local CA. */
export async function rehearsalBrowserArgs(origin: URL): Promise<string[]> {
  if (origin.hostname !== 'localhost') return []
  const leaf = await new Promise<Buffer>((resolve, reject) => {
    const socket = connect(
      { host: origin.hostname, port: Number(origin.port), servername: origin.hostname },
      () => {
        const cert = socket.getPeerCertificate()
        socket.end()
        resolve(cert.raw)
      },
    )
    socket.once('error', reject)
  })
  const key = new X509Certificate(leaf).publicKey.export({ type: 'spki', format: 'der' })
  return [
    '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64'),
  ]
}
