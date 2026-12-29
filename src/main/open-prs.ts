import { readFileSync, writeFileSync } from 'fs'

/** a PR first seen open this long ago and never merged is no longer waited for */
const KEEP_MS = 60 * 24 * 3_600_000

interface Seen {
  number: number
  at: number
}

/** The last open PR per branch, in a file so a merge while the app is closed is noticed too. */
export class OpenPrs {
  private seen: Map<string, Seen> | null = null

  constructor(
    private readonly file: () => string,
    private readonly now: () => number = Date.now
  ) {}

  get(key: string): number | undefined {
    return this.load().get(key)?.number
  }

  set(key: string, number: number): void {
    this.load().set(key, { number, at: this.now() })
    this.save()
  }

  delete(key: string): void {
    if (this.load().delete(key)) this.save()
  }

  private load(): Map<string, Seen> {
    if (this.seen) return this.seen
    this.seen = new Map()
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as Record<string, Seen>
      for (const [key, s] of Object.entries(raw)) {
        if (typeof s?.number === 'number' && this.now() - s.at < KEEP_MS) this.seen.set(key, s)
      }
    } catch {
      /* none yet */
    }
    return this.seen
  }

  private save(): void {
    try {
      writeFileSync(this.file(), JSON.stringify(Object.fromEntries(this.load())))
    } catch {
      /* best effort */
    }
  }
}
