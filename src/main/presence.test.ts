import { describe, expect, it } from 'vitest'
import { PresenceTracker, SETTLE_MS, TYPING_MS, type Presence } from './presence'

function setup(): {
  tracker: PresenceTracker
  sent: Presence[]
  advance: (ms: number) => void
  go: (tab: string | null) => void
} {
  let now = 0
  let where: string | null = null
  const timers: { at: number; fn: () => void }[] = []
  const sent: Presence[] = []
  const tracker = new PresenceTracker({
    where: () => where,
    send: (p) => sent.push(p),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn }
      timers.push(t)
      return t
    },
    clearTimer: (t) => {
      const i = timers.indexOf(t as (typeof timers)[number])
      if (i >= 0) timers.splice(i, 1)
    }
  })
  const advance = (ms: number): void => {
    now += ms
    for (const t of timers.filter((t) => t.at <= now)) {
      timers.splice(timers.indexOf(t), 1)
      t.fn()
    }
  }
  return {
    tracker,
    sent,
    advance,
    go: (tab: string | null) => {
      where = tab
    }
  }
}

describe('PresenceTracker', () => {
  it('says which tab you are on once focus settles, and only when it changes', () => {
    const { tracker, sent, advance, go } = setup()
    go('a')
    tracker.changed()
    expect(sent).toEqual([])
    advance(SETTLE_MS)
    expect(sent).toEqual([{ tabId: 'a', typing: false }])
    tracker.changed()
    advance(SETTLE_MS)
    expect(sent).toHaveLength(1)
  })

  it('does not flap when focus moves between two windows', () => {
    const { tracker, sent, advance, go } = setup()
    go('a')
    tracker.changed()
    advance(SETTLE_MS)
    go(null)
    tracker.changed()
    advance(SETTLE_MS / 2)
    go('b')
    tracker.changed()
    advance(SETTLE_MS)
    expect(sent).toEqual([
      { tabId: 'a', typing: false },
      { tabId: 'b', typing: false }
    ])
  })

  it('says you are typing in the tab, and that you stopped a while after the last key', () => {
    const { tracker, sent, advance, go } = setup()
    go('a')
    tracker.typed('a')
    advance(TYPING_MS - 1)
    tracker.typed('a')
    expect(sent).toEqual([{ tabId: 'a', typing: true }])
    advance(TYPING_MS)
    expect(sent).toEqual([
      { tabId: 'a', typing: true },
      { tabId: 'a', typing: false }
    ])
  })

  it('is nowhere when no window has focus, typed or not', () => {
    const { tracker, sent, advance, go } = setup()
    go('a')
    tracker.typed('a')
    go(null)
    tracker.changed()
    advance(SETTLE_MS)
    expect(sent.at(-1)).toEqual({ tabId: null, typing: false })
  })
})
