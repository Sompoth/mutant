import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import packageInfo from './package.json'

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, workspaceRoot, '')
  const proxy = {
    '/health': env.CLIENT_PROXY_TARGET || `http://127.0.0.1:${env.SERVER_PORT || 2567}`,
  }
  return {
    plugins: [react()],
    define: { __BUILD_VERSION__: JSON.stringify(packageInfo.version) },
    publicDir: '../../assets',
    envDir: workspaceRoot,
    server: {
      host: env.CLIENT_HOST || '127.0.0.1',
      port: Number(env.CLIENT_PORT || 5173),
      strictPort: true,
      proxy,
    },
    preview: { host: env.CLIENT_HOST || '127.0.0.1', proxy },
  }
})
