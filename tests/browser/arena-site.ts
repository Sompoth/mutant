import { resolve } from 'node:path'
import { createServer } from 'vite'

/** Serve the ordinary guest UI against the game server owned by this test. */
export async function openArenaSite(target: string) {
  const site = await createServer({
    root: process.env.PROFILE_CLIENT_ROOT ?? 'apps/client',
    publicDir: resolve('assets'),
    configFile: 'apps/client/vite.config.ts',
    logLevel: 'error',
    server: {
      host: '127.0.0.1',
      port: 15174,
      strictPort: false,
      hmr: false,
      proxy: {
        '/health': target,
        '/arena-net': { target, ws: true, rewrite: (path) => path.replace(/^\/arena-net/, '') },
      },
    },
  })
  await site.listen()
  const web = site.httpServer!.address()
  if (!web || typeof web === 'string') throw new Error('Missing browser listener')

  return { site, origin: 'http://127.0.0.1:' + web.port }
}
