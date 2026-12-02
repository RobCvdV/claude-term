/** A deadline passed while the Mac was put to sleep by hand still ends the hold this soon after. */
const CHECK_MS = 60_000

export interface PowerBlocker {
  start: () => number
  stop: (id: number) => void
}

/** Holds off system sleep until a set time, then lets go by itself. */
export class KeepAwake {
  private id: number | null = null
  private until: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly power: PowerBlocker,
    /** the time ran out, or was already past (not called for `hold(null)` or `release()`) */
    private readonly onExpired: () => void = () => {}
  ) {}

  get holding(): boolean {
    return this.id !== null
  }

  /** Hold until `until` (epoch ms); null or a time already past lets go now. */
  hold(until: number | null): void {
    this.clearTimer()
    if (until === null || until <= Date.now()) {
      this.release()
      if (until !== null) this.onExpired()
      return
    }
    this.until = until
    if (this.id === null) this.id = this.power.start()
    this.schedule()
  }

  release(): void {
    this.clearTimer()
    this.until = null
    if (this.id === null) return
    this.power.stop(this.id)
    this.id = null
  }

  private schedule(): void {
    const left = (this.until ?? 0) - Date.now()
    this.timer = setTimeout(
      () => {
        this.timer = null
        if (this.until !== null && Date.now() < this.until) return this.schedule()
        this.release()
        this.onExpired()
      },
      Math.max(0, Math.min(left, CHECK_MS))
    )
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
