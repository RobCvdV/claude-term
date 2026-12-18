import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviveQueue } from './revive-queue'

describe('ReviveQueue', () => {
  let started: string[]
  const job = (id: string) => async (): Promise<void> => {
    started.push(id)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    started = []
  })
  afterEach(() => vi.useRealTimers())

  it('starts the first right away and the rest one gap apart', () => {
    const q = new ReviveQueue(1000)
    q.add('a', job('a'))
    q.add('b', job('b'))
    q.add('c', job('c'))
    vi.advanceTimersByTime(0)
    expect(started).toEqual(['a'])
    vi.advanceTimersByTime(999)
    expect(started).toEqual(['a'])
    vi.advanceTimersByTime(1)
    expect(started).toEqual(['a', 'b'])
    vi.advanceTimersByTime(1000)
    expect(started).toEqual(['a', 'b', 'c'])
    expect(q.has('c')).toBe(false)
  })

  it('starts a promoted tab at once and keeps the gap after it', () => {
    const q = new ReviveQueue(1000)
    q.add('a', job('a'))
    q.add('b', job('b'))
    q.add('c', job('c'))
    vi.advanceTimersByTime(0)
    vi.advanceTimersByTime(500)
    q.promote('c')
    expect(started).toEqual(['a', 'c'])
    vi.advanceTimersByTime(999)
    expect(started).toEqual(['a', 'c'])
    vi.advanceTimersByTime(1)
    expect(started).toEqual(['a', 'c', 'b'])
  })

  it('never starts a cancelled or cleared tab', () => {
    const q = new ReviveQueue(1000)
    q.add('a', job('a'))
    q.add('b', job('b'))
    q.add('c', job('c'))
    q.cancel('b')
    vi.advanceTimersByTime(5000)
    expect(started).toEqual(['a', 'c'])
    q.add('d', job('d'))
    q.add('e', job('e'))
    vi.advanceTimersByTime(500)
    q.clear()
    vi.advanceTimersByTime(5000)
    expect(started).toEqual(['a', 'c', 'd'])
  })

  it('ignores promoting a tab that is not queued', () => {
    const q = new ReviveQueue(1000)
    q.promote('x')
    vi.advanceTimersByTime(5000)
    expect(started).toEqual([])
  })
})
