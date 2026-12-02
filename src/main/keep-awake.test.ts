import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepAwake } from './keep-awake'

describe('KeepAwake', () => {
  let started = 0
  let stopped: number[] = []
  let expired = 0
  const power = { start: () => ++started, stop: (id: number) => stopped.push(id) }
  const make = (): KeepAwake => new KeepAwake(power, () => expired++)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0))
    started = 0
    stopped = []
    expired = 0
  })
  afterEach(() => vi.useRealTimers())

  it('holds until the set time, then lets go and says so', () => {
    const k = make()
    k.hold(Date.now() + 3 * 3600_000)
    expect(k.holding).toBe(true)
    vi.advanceTimersByTime(3 * 3600_000 - 1)
    expect(k.holding).toBe(true)
    vi.advanceTimersByTime(1)
    expect(k.holding).toBe(false)
    expect(stopped).toEqual([1])
    expect(expired).toBe(1)
  })

  it('a new time keeps the same hold', () => {
    const k = make()
    k.hold(Date.now() + 60_000)
    k.hold(Date.now() + 3600_000)
    vi.advanceTimersByTime(120_000)
    expect(started).toBe(1)
    expect(k.holding).toBe(true)
  })

  it('a deadline passed during a manual sleep ends within a minute of waking', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    // the clock jumps while timers were frozen
    vi.setSystemTime(Date.now() + 5 * 3600_000)
    vi.advanceTimersByTime(60_000)
    expect(k.holding).toBe(false)
    expect(expired).toBe(1)
  })

  it('null lets go; a time already past (left from before a restart) has run out', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    k.hold(null)
    expect(k.holding).toBe(false)
    expect(expired).toBe(0)
    k.hold(Date.now() - 1)
    expect(started).toBe(1)
    expect(expired).toBe(1)
  })

  it('release on quit keeps no timer running', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    k.release()
    vi.advanceTimersByTime(2 * 3600_000)
    expect(expired).toBe(0)
    expect(stopped).toEqual([1])
  })
})
