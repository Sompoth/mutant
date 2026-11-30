export interface ServerConfig {
  readonly host: string
  readonly port: number
}

export function readServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const host = (env.SERVER_HOST ?? '127.0.0.1').trim()
  const portText = env.SERVER_PORT ?? '2567'
  const port = Number(portText)

  if (!host) {
    throw new Error('SERVER_HOST must contain a hostname or IP address.')
  }
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    throw new Error('SERVER_PORT must be an integer between 1 and 65535.')
  }
  return { host, port }
}
