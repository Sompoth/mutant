import type { Room } from 'colyseus.js'
import type { ArenaSnapshot } from '@mutant-io/shared'
import type { EatStats } from './interactions.js'

export interface NetworkMeasurements {
  frameMs: number | null
  jitterMs: number | null
  tickHz: number | null
  tickMs: number | null
  snapshotHz: number | null
  intervalMs: number | null
  downBps: number | null
  upBps: number | null
  frameBytes: number | null
  pending: number
  correction: number | null
  bufferMs: number
  underruns: number
  queuedBytes: number | null
  unsent: number
  congested: boolean
  deliveryStalled: boolean
  serverQueued: number | null
  skipped: number | null
  visibleEntities: number | null
  /** Locally predicted interactions awaiting the host. */
  pendingInteractions: number
  /** Smoothed delay from local feedback to host confirmation, in ms. */
  confirmMs: number | null
  confirmedPredictions: number
  rejectedPredictions: number
  /** Rival absorptions shown before confirmation, and why any were undone. */
  eats: EatStats
}
/** Counts binary Colyseus payloads on the browser socket, excluding WS and TLS framing. */
export class ConnectionMeter {
  private incoming = 0
  private outgoing = 0
  private frames = 0
  private started = performance.now()
  private lastFrame: number | undefined
  private download: number | null = null
  private upload: number | null = null
  private hz: number | null = null
  private interval: number | null = null
  lastBytes: number | null = null
  timing: ArenaSnapshot['timing']
  private socket: WebSocket | undefined
  attach(room: Room) {
    const transport = room.connection.transport
    const ws = 'ws' in transport ? transport.ws : undefined
    if (!(ws instanceof WebSocket)) return () => {}
    this.started = performance.now()
    this.socket = ws
    const received = (e: MessageEvent<ArrayBuffer>) => {
      this.incoming += e.data.byteLength
      this.lastBytes = e.data.byteLength
    }
    ws.addEventListener('message', received, { capture: true })
    const send = transport.send
    transport.send = (bytes) => {
      send.call(transport, bytes)
      this.outgoing += bytes.byteLength
    }
    return () => {
      ws.removeEventListener('message', received, true)
      transport.send = send
      this.socket = undefined
    }
  }
  snapshot(now: number, timing: ArenaSnapshot['timing']) {
    if (timing) this.timing = timing
    if (this.lastFrame !== undefined) this.interval = now - this.lastFrame
    this.lastFrame = now
    this.frames++
  }
  get queued() {
    return this.socket?.bufferedAmount ?? null
  }
  rates(now = performance.now()) {
    const elapsed = now - this.started
    if (elapsed >= 1000) {
      this.hz = this.lastFrame === undefined ? null : (this.frames * 1000) / elapsed
      this.download = this.socket ? (this.incoming * 1000) / elapsed : null
      this.upload = this.socket ? (this.outgoing * 1000) / elapsed : null
      this.incoming = this.outgoing = this.frames = 0
      this.started = now
    }
    return {
      snapshotHz: this.hz,
      intervalMs: this.interval,
      downBps: this.download,
      upBps: this.upload,
    }
  }
}
