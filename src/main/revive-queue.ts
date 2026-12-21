import type { TabId } from '../shared/types'

interface Job {
  tabId: TabId
  run: () => Promise<void>
}

/**
 * Starts restored sessions one at a time, `gapMs` apart. Each claude start
 * launches its MCP servers and opens many sockets; starting every saved tab at
 * once is a burst that can hang the macOS network stack.
 */
export class ReviveQueue {
  private jobs: Job[] = []
  private timer: NodeJS.Timeout | null = null
  private lastStart = -Infinity

  constructor(private gapMs: number) {}

  add(tabId: TabId, run: () => Promise<void>): void {
    this.jobs.push({ tabId, run })
    this.schedule()
  }

  has(tabId: TabId): boolean {
    return this.jobs.some((j) => j.tabId === tabId)
  }

  /** Start this tab now, ahead of the rest: someone is looking at it. */
  promote(tabId: TabId): void {
    const i = this.jobs.findIndex((j) => j.tabId === tabId)
    if (i < 0) return
    const [job] = this.jobs.splice(i, 1)
    this.start(job)
    this.reschedule()
  }

  cancel(tabId: TabId): void {
    this.jobs = this.jobs.filter((j) => j.tabId !== tabId)
    if (this.jobs.length === 0) this.stopTimer()
  }

  clear(): void {
    this.jobs = []
    this.stopTimer()
  }

  private start(job: Job): void {
    this.lastStart = Date.now()
    job.run().catch((err) => console.error('[revive] spawn failed', job.tabId, err))
  }

  private schedule(): void {
    if (this.timer || this.jobs.length === 0) return
    const wait = Math.max(0, this.lastStart + this.gapMs - Date.now())
    this.timer = setTimeout(() => {
      this.timer = null
      const job = this.jobs.shift()
      if (job) this.start(job)
      this.schedule()
    }, wait)
  }

  private reschedule(): void {
    this.stopTimer()
    this.schedule()
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
