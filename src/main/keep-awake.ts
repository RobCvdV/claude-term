/** A deadline passed while the Mac was put to sleep by hand still ends the hold this soon after. */
const CHECK_MS = 60_000

export interface PowerBlocker {
  /** `screen` keeps the display on too */
  start: (screen: boolean) => number
  stop: (id: number) => void
  /** wake the Mac fully, screen included */
  wake: () => void
}

/** Holds off system sleep until a set time, then lets go by itself. */
export class KeepAwake {
  private id: number | null = null
  private screen = false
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
  hold(until: number | null, screen = false): void {
    this.clearTimer()
    if (until === null || until <= Date.now()) {
      this.release()
      if (until !== null) this.onExpired()
      return
    }
    const fresh = this.until === null || this.until <= Date.now()
    this.until = until
    if (this.id === null || this.screen !== screen) {
      const old = this.id
      this.id = this.power.start(screen)
      this.screen = screen
      if (old !== null) this.power.stop(old)
    }
    // macOS ignores the hold during a dark wake (its short wakes while asleep)
    if (fresh) this.power.wake()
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
