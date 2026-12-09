import { describe, expect, it } from 'vitest'
import type { TabStatus } from '../../shared/types'
import { SessionClock } from './session-clock'

const status = (activity: TabStatus['activity'], claudeActive = true): TabStatus =>
  ({ tabId: 't1', claudeActive, activity }) as TabStatus

describe('SessionClock', () => {
  it('knows nothing of a session it never saw working', () => {
    const clock = new SessionClock()
    clock.observe(status('idle'), 1_000)
    expect(clock.idleSince('t1')).toBeNull()
  })

  it('notes when a session stops working, and keeps it while it stays quiet', () => {
    const clock = new SessionClock()
    clock.observe(status('busy'), 1_000)
    expect(clock.idleSince('t1')).toBeNull()
    clock.observe(status('needs-attention'), 2_000)
    clock.observe(status('idle'), 3_000)
    expect(clock.idleSince('t1')).toBe(2_000)
  })

  it('forgets a session that ended', () => {
    const clock = new SessionClock()
    clock.observe(status('busy'), 1_000)
    clock.observe(status('idle'), 2_000)
    clock.observe(status('idle', false), 3_000)
    expect(clock.idleSince('t1')).toBeNull()
  })
})
