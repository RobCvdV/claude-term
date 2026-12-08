import type { TabId } from '../shared/types'

/** Where you are: the tab in front of the focused window, and whether you type in it. */
export interface Presence {
  tabId: TabId | null
  typing: boolean
}

/** a keystroke counts as typing for this long */
export const TYPING_MS = 4_000
/** focus moving between two of our windows blurs one before the other gains it */
export const SETTLE_MS = 150

export interface PresenceDeps {
  /** the active tab of the focused terminal window; null when none has focus */
  where: () => TabId | null
  send: (presence: Presence) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

/** Tells assistant devices where you are, only when that changes. */
export class PresenceTracker {
  private sent: Presence = { tabId: null, typing: false }
  private typedTab: TabId | null = null
  private typedAt = -Infinity
  private settleTimer: unknown = null
  private typingTimer: unknown = null
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (timer: unknown) => void

  constructor(private readonly deps: PresenceDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms)
        t.unref?.()
        return t
      })
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout))
  }

  current(): Presence {
    const tabId = this.deps.where()
    const typing =
      tabId !== null && tabId === this.typedTab && this.now() - this.typedAt < TYPING_MS
    return { tabId, typing }
  }

  /** Focus or a window's active tab may have changed: looked at once things settle. */
  changed(): void {
    if (this.settleTimer !== null) this.clearTimer(this.settleTimer)
    this.settleTimer = this.setTimer(() => {
      this.settleTimer = null
      this.check()
    }, SETTLE_MS)
  }

  /** A key was typed in this tab. */
  typed(tabId: TabId): void {
    this.typedTab = tabId
    this.typedAt = this.now()
    if (this.typingTimer !== null) this.clearTimer(this.typingTimer)
    this.typingTimer = this.setTimer(() => {
      this.typingTimer = null
      this.check()
    }, TYPING_MS)
    this.check()
  }

  private check(): void {
    const next = this.current()
    if (next.tabId === this.sent.tabId && next.typing === this.sent.typing) return
    this.sent = next
    this.deps.send(next)
  }
}
