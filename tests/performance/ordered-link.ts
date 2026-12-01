import { createConnection, createServer, type Socket } from 'node:net'

/** A lost segment delays all subsequent bytes on its direction of this reliable stream. */
export async function orderedLink(port: number) {
  const sockets = new Set<Socket>()
  let rtt = 0,
    generation = 0,
    stalls = 0
  function pipe(source: Socket, target: Socket, seed: number) {
    let due = 0,
      epoch = -1,
      segments = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    const queue: { at: number; bytes: Buffer | null }[] = []
    function drain() {
      timer = undefined
      while (queue.length && !target.destroyed) {
        const next = queue[0]!,
          remaining = next.at - performance.now()
        if (remaining > 0) {
          timer = setTimeout(drain, Math.ceil(remaining))
          return
        }
        queue.shift()
        if (next.bytes) target.write(next.bytes)
        else target.end()
      }
    }
    source.on('data', (bytes: Buffer) => {
      if (epoch !== generation) {
        epoch = generation
        segments = 0
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const jitter = ((seed / 2 ** 32) * 2 - 1) * Math.min(16, rtt * 0.12)
      const count = Math.ceil(bytes.length / 1460)
      const lost = rtt > 0 && Math.floor((segments + count) / 32) !== Math.floor(segments / 32)
      segments += count
      if (lost) stalls++
      due = Math.max(due, performance.now() + rtt / 2 + jitter + (lost ? Math.max(35, rtt) : 0))
      queue.push({ at: due, bytes })
      if (!timer) drain()
    })
    source.on('end', () => {
      queue.push({ at: due, bytes: null })
      if (!timer) drain()
    })
    target.on('close', () => {
      if (timer) clearTimeout(timer)
      queue.length = 0
    })
  }
  const proxy = createServer({ allowHalfOpen: true }, (front) => {
    const back = createConnection({ host: '127.0.0.1', port, allowHalfOpen: true })
    for (const [s, peer] of [
      [front, back],
      [back, front],
    ] as const) {
      sockets.add(s)
      s.setNoDelay(true)
      s.on('error', () => {
        s.destroy()
        peer.destroy()
      })
      s.on('close', () => sockets.delete(s))
    }
    pipe(front, back, 17)
    pipe(back, front, 53)
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const address = proxy.address()
  if (!address || typeof address === 'string') throw Error('Missing shaper port')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    setRtt(ms: number) {
      rtt = ms
      generation++
      stalls = 0
    },
    stats() {
      return { holStalls: stalls }
    },
    async close() {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => proxy.close(() => r()))
    },
  }
}
