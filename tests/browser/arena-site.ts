import { resolve } from 'node:path'
import { createServer, preview, type ViteDevServer, type PreviewServer } from 'vite'

/** Serve the ordinary guest UI against the game server owned by this test. */
export function openArenaSite(target: string): Promise<{ site: ViteDevServer; origin: string }>
export function openArenaSite(
  target: string,
  releaseDirectory: string | undefined,
): Promise<{ site: ViteDevServer | PreviewServer; origin: string }>
export async function openArenaSite(target: string, releaseDirectory?: string) {
  const proxy = {
    '/health': target,
    '/arena-net': { target, ws: true, rewrite: (path: string) => path.replace(/^\/arena-net/, '') },
  }
  const settings = { host: '127.0.0.1', port: 15174, strictPort: false, proxy }
  const config = {
    root: process.env.PROFILE_CLIENT_ROOT ?? 'apps/client',
    publicDir: resolve('assets'),
    configFile: 'apps/client/vite.config.ts',
    logLevel: 'error' as const,
  }
  const site = releaseDirectory
    ? await preview({ ...config, build: { outDir: resolve(releaseDirectory) }, preview: settings })
    : await createServer({ ...config, server: { ...settings, hmr: false } }).then((s) => s.listen())
  const web = site.httpServer!.address()
  if (!web || typeof web === 'string') throw new Error('Missing browser listener')
  return { site, origin: 'http://127.0.0.1:' + web.port }
}
