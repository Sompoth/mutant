import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)
async function docker(...args: string[]) {
  return (await exec('docker', args, { windowsHide: true })).stdout.trim()
}

/** Desktop's host gateway reaches the loopback game fixture. Only the disposable proxy has NET_ADMIN. */
export async function netemLink(port: number) {
  const id = await docker(
    'run',
    '-d',
    '--rm',
    '--cap-add',
    'NET_ADMIN',
    '-p',
    '127.0.0.1::9000',
    'mutant-local-netem',
    'TCP4-LISTEN:9000,reuseaddr,fork,nodelay',
    'TCP4:host.docker.internal:' + port + ',nodelay',
  )
  const inside = (...args: string[]) => docker('exec', id, ...args)
  async function close() {
    await docker('stop', '-t', '0', id)
  }
  try {
    const mapped = await docker('port', id, '9000/tcp')
    if (!/^127\.0\.0\.1:\d+$/.test(mapped)) throw Error('Unexpected QA proxy mapping')
    let active = false,
      initialRetrans = 0
    async function retransmissions() {
      const counters = await inside('nstat', '-az', 'TcpRetransSegs')
      return Number(counters.match(/TcpRetransSegs\s+(\d+)/)?.[1] ?? 0)
    }
    return {
      origin: 'http://' + mapped,
      async setRtt(ms: number) {
        if (ms > 0) {
          initialRetrans = await retransmissions()
          await inside(
            'tc',
            'qdisc',
            'replace',
            'dev',
            'eth0',
            'root',
            'netem',
            'delay',
            ms / 2 + 'ms',
            Math.min(16, ms * 0.12) + 'ms',
            'loss',
            'random',
            '3.3%',
          )
          active = true
        } else if (active) {
          await inside('tc', 'qdisc', 'del', 'dev', 'eth0', 'root')
          active = false
        }
      },
      async stats() {
        const qdisc = await inside('tc', '-s', 'qdisc', 'show', 'dev', 'eth0')
        const drops = qdisc.match(/dropped (\d+)/)
        if (!drops) throw Error('Missing netem counters')
        return {
          packetDrops: Number(drops[1]),
          tcpRetransmissions: (await retransmissions()) - initialRetrans,
        }
      },
      close,
    }
  } catch (e) {
    await close()
    throw e
  }
}
