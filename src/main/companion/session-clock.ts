import type { TabStatus } from '../../shared/types'

/** When each session last stopped working, for the board's time in state. */
export class SessionClock {
  /** 'busy' while it works; unknown until it has been seen working */
  private since = new Map<string, number | 'busy'>()

  observe(status: TabStatus, now = Date.now()): void {
    if (!status.claudeActive) this.since.delete(status.tabId)
    else if (status.activity === 'busy') this.since.set(status.tabId, 'busy')
    else if (this.since.get(status.tabId) === 'busy') this.since.set(status.tabId, now)
  }

  /** null while it works, or when it hasn't been seen stop since the app started */
  idleSince(tabId: string): number | null {
    const at = this.since.get(tabId)
    return typeof at === 'number' ? at : null
  }
}
