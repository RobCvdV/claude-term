import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepAwake } from './keep-awake'

describe('KeepAwake', () => {
  let started = 0
  let stopped: number[] = []
  let expired = 0
  let screens: boolean[] = []
  let woken = 0
  const power = {
    start: (screen: boolean) => {
      screens.push(screen)
      return ++started
    },
    stop: (id: number) => stopped.push(id),
    wake: () => woken++
  }
  const make = (): KeepAwake => new KeepAwake(power, () => expired++)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0))
    started = 0
    stopped = []
    expired = 0
    screens = []
    woken = 0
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
  it('wakes the Mac when a hold starts: one taken while half-awake holds nothing', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    expect(woken).toBe(1)
    k.hold(Date.now() + 2 * 3600_000)
    expect(woken).toBe(1)
    k.hold(null)
    k.hold(Date.now() - 1)
    expect(woken).toBe(1)
  })

  it('wakes it too when the new time replaces one that ran out during a sleep', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    vi.setSystemTime(Date.now() + 15 * 3600_000)
    k.hold(Date.now() + 10 * 3600_000)
    expect(woken).toBe(2)
    expect(k.holding).toBe(true)
  })

  it('leaves the screen alone unless asked to keep it on', () => {
    const k = make()
    k.hold(Date.now() + 3600_000)
    expect(screens).toEqual([false])
    k.hold(null)
    k.hold(Date.now() + 3600_000, true)
    expect(screens).toEqual([false, true])
  })

  it('the screen switch takes effect during a hold, and never leaves two', () => {
    const k = make()
    const until = Date.now() + 3600_000
    k.hold(until)
    k.hold(until, true)
    expect(screens).toEqual([false, true])
    expect(stopped).toEqual([1])
    k.hold(until, true)
    expect(started).toBe(2)
    k.hold(until, false)
    expect(stopped).toEqual([1, 2])
    expect(woken).toBe(1)
    vi.advanceTimersByTime(3600_000)
    expect(stopped).toEqual([1, 2, 3])
    expect(k.holding).toBe(false)
  })
})
