import { NO_AWAKE_SCHEDULE, type AwakeSchedule } from 'claude-term-protocol'
import { describe, expect, it } from 'vitest'
import { awakeState, clampUntil, schedulePatch } from './awake-schedule'

// Monday 14 December 2026
const mon = (h: number, m = 0): Date => new Date(2026, 11, 14, h, m)
const workdays = (from: number, to: number): AwakeSchedule =>
  NO_AWAKE_SCHEDULE.map((_, day) => (day >= 1 && day <= 5 ? { from, to } : null))
const nine2six = workdays(9 * 60, 18 * 60)
const six = mon(18).getTime()

describe('schedulePatch', () => {
  it('holds until the window ends when the app starts or runs inside it', () => {
    const s = { awakeUntil: null, awakeSchedule: nine2six, awakeScheduleApplied: null }
    expect(schedulePatch(s, mon(8, 59))).toBeNull()
    expect(schedulePatch(s, mon(10))).toEqual({ awakeUntil: six, awakeScheduleApplied: six })
  })

  it('keeps a later time set by hand', () => {
    const later = mon(21).getTime()
    const s = { awakeUntil: later, awakeSchedule: nine2six, awakeScheduleApplied: null }
    expect(schedulePatch(s, mon(10))).toEqual({ awakeUntil: later, awakeScheduleApplied: six })
  })

  it('does not take a cancelled window up again', () => {
    const s = { awakeUntil: null, awakeSchedule: nine2six, awakeScheduleApplied: six }
    expect(schedulePatch(s, mon(11))).toBeNull()
    // the next day's window is a new one
    expect(schedulePatch(s, new Date(2026, 11, 15, 9))).toEqual({
      awakeUntil: new Date(2026, 11, 15, 18).getTime(),
      awakeScheduleApplied: new Date(2026, 11, 15, 18).getTime()
    })
  })

  it("moves a scheduled hold with today's new times, and ends it when today has none", () => {
    const held = { awakeUntil: six, awakeSchedule: nine2six, awakeScheduleApplied: six }
    const longer = { ...held, awakeSchedule: workdays(9 * 60, 20 * 60) }
    const eight = mon(20).getTime()
    expect(schedulePatch(longer, mon(11), held)).toEqual({
      awakeUntil: eight,
      awakeScheduleApplied: eight
    })
    const none = { ...held, awakeSchedule: NO_AWAKE_SCHEDULE }
    expect(schedulePatch(none, mon(11), held)).toEqual({
      awakeUntil: null,
      awakeScheduleApplied: null
    })
  })

  it('leaves a hold set by hand alone when the times change', () => {
    const later = mon(21).getTime()
    const held = { awakeUntil: later, awakeSchedule: nine2six, awakeScheduleApplied: six }
    const none = { ...held, awakeSchedule: NO_AWAKE_SCHEDULE }
    expect(schedulePatch(none, mon(11), held)).toBeNull()
  })
})

describe('awakeState', () => {
  it('says whether the hold is the schedule’s', () => {
    const now = mon(10).getTime()
    expect(
      awakeState({ awakeUntil: six, awakeSchedule: nine2six, awakeScheduleApplied: six }, now)
    ).toEqual({ until: six, scheduled: true, schedule: nine2six })
    expect(
      awakeState({ awakeUntil: six + 1, awakeSchedule: nine2six, awakeScheduleApplied: six }, now)
        .scheduled
    ).toBe(false)
    expect(
      awakeState({ awakeUntil: now - 1, awakeSchedule: nine2six, awakeScheduleApplied: null }, now)
        .until
    ).toBeNull()
  })
})

describe('clampUntil', () => {
  it('drops a time already past and caps one too far ahead', () => {
    const now = mon(10).getTime()
    expect(clampUntil(now - 1, now)).toBeNull()
    expect(clampUntil(null, now)).toBeNull()
    expect(clampUntil(now + 3_600_000, now)).toBe(now + 3_600_000)
    expect(clampUntil(now + 48 * 3_600_000, now)).toBe(now + 24 * 3_600_000)
  })
})
