import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CompetitiveReceipt, LifeReceipt, ProgressRepository } from './contracts.js'

type Receipt = LifeReceipt | CompetitiveReceipt
const forDuel = (r: Receipt): r is CompetitiveReceipt =>
  'kind' in r && (r.kind === 'duel' || r.kind === 'duo' || r.kind === 'survival')
export class ReceiptOutbox {
  private pending = new Map<string, { receipt: Receipt; saved?: () => void; persisted: boolean }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private stopped = false
  private recovered = false
  onRetry?: () => void
  constructor(
    private repo: ProgressRepository,
    private directory: string,
    private retryMs = 3000,
  ) {
    this.schedule(0)
  }
  count(account: string) {
    return [...this.pending.values()].filter(
      (p) => !forDuel(p.receipt) && p.receipt.account === account,
    ).length
  }
  enqueue(receipt: Receipt, saved?: () => void) {
    this.pending.set(receipt.id, { receipt, ...(saved ? { saved } : {}), persisted: false })
    this.schedule(0)
  }
  private schedule(delay: number) {
    if (this.stopped || this.running) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      void this.flush()
    }, delay)
    this.timer.unref()
  }
  flush(): Promise<void> {
    if (this.running) return this.running
    let failed = false
    return (this.running = this.drain()
      .catch(() => {
        failed = true
        if (this.onRetry) this.onRetry()
        else
          console.warn(
            'Progression storage unavailable. Completed results remain queued for retry.',
          )
      })
      .finally(() => {
        this.running = undefined
        if (this.pending.size || !this.recovered) this.schedule(failed ? this.retryMs : 0)
      }))
  }
  private async drain() {
    await mkdir(this.directory, { recursive: true })
    if (!this.recovered) {
      for (const name of await readdir(this.directory)) {
        if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue
        const data = JSON.parse(await readFile(join(this.directory, name), 'utf8')) as Receipt
        if (!forDuel(data)) data.endedAt = new Date(data.endedAt)
        if (!this.pending.has(data.id))
          this.pending.set(data.id, { receipt: data, persisted: true })
      }
      this.recovered = true
    }
    // Persist the entire batch before touching a potentially unavailable database.
    for (const item of this.pending.values()) {
      if (item.persisted) continue
      const path = join(this.directory, item.receipt.id + '.json')
      await writeFile(path + '.tmp', JSON.stringify(item.receipt), { mode: 0o600, flush: true })
      await rename(path + '.tmp', path)
      item.persisted = true
    }
    for (const [id, item] of this.pending) {
      if (!item.persisted) continue
      if (forDuel(item.receipt)) await this.repo.recordDuel(item.receipt)
      else await this.repo.record(item.receipt)
      await unlink(join(this.directory, id + '.json'))
      this.pending.delete(id)
      item.saved?.()
    }
  }
  async close() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.running
    await this.flush()
  }
}
