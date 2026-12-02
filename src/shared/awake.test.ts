import { describe, expect, it } from 'vitest'
import { describeUntil, parseAwakeUntil } from './awake'

const now = new Date(2026, 11, 2, 10, 59, 10)
const at = (d: number, h: number, m: number): number => new Date(2026, 11, d, h, m).getTime()

describe('parseAwakeUntil', () => {
  it('a clock time is its next occurrence', () => {
    expect(parseAwakeUntil('19:00', now)).toBe(at(2, 19, 0))
    expect(parseAwakeUntil('19.30', now)).toBe(at(2, 19, 30))
    expect(parseAwakeUntil('19', now)).toBe(at(2, 19, 0))
    expect(parseAwakeUntil('2:00', now)).toBe(at(3, 2, 0))
    expect(parseAwakeUntil('10:59', now)).toBe(at(3, 10, 59))
  })

  it('a span counts from now, up to a day', () => {
    expect(parseAwakeUntil('2h', now)).toBe(now.getTime() + 2 * 3600_000)
    expect(parseAwakeUntil('90m', now)).toBe(now.getTime() + 90 * 60_000)
    expect(parseAwakeUntil('1h 30m', now)).toBe(now.getTime() + 90 * 60_000)
    expect(parseAwakeUntil('24h', now)).toBe(now.getTime() + 24 * 3600_000)
    expect(parseAwakeUntil('25h', now)).toBeNull()
    expect(parseAwakeUntil('0m', now)).toBeNull()
  })

  it('anything else is not a time', () => {
    for (const s of ['', 'soon', '24:00', '19:60', 'h', '2d', '-1h']) {
      expect(parseAwakeUntil(s, now)).toBeNull()
    }
  })
})

describe('describeUntil', () => {
  it('says the time, and "tomorrow" past midnight', () => {
    expect(describeUntil(at(2, 19, 0), now)).toBe('19:00')
    expect(describeUntil(at(3, 2, 5), now)).toBe('tomorrow 02:05')
  })
})
