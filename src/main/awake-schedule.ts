import { awakeWindowEnd, type AwakeSchedule, type AwakeState } from 'claude-term-protocol'
import { AWAKE_MAX_MS } from '../shared/awake'
import type { AppSettings } from '../shared/types'

type AwakeFields = Pick<AppSettings, 'awakeUntil' | 'awakeSchedule' | 'awakeScheduleApplied'>

const same = (a: AwakeSchedule, b: AwakeSchedule): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * What to change so the daily schedule holds the Mac awake now; null when
 * nothing needs to. A window is taken up once: a hold you cancel inside it
 * stays cancelled, also across a restart, until the next window starts.
 * `before` is the settings as they were, to see the schedule itself change.
 */
export function schedulePatch(
  s: AwakeFields,
  now: Date,
  before?: AwakeFields
): Partial<AwakeFields> | null {
  const end = awakeWindowEnd(s.awakeSchedule, now)
  // you moved the times of a hold the schedule set: the hold moves with them
  if (
    before &&
    !same(before.awakeSchedule, s.awakeSchedule) &&
    s.awakeUntil !== null &&
    s.awakeUntil === s.awakeScheduleApplied &&
    end !== s.awakeUntil
  )
    return { awakeUntil: end, awakeScheduleApplied: end }
  if (end === null || end === s.awakeScheduleApplied) return null
  return { awakeUntil: Math.max(s.awakeUntil ?? 0, end), awakeScheduleApplied: end }
}

/** The hold as devices see it. */
export function awakeState(s: AwakeFields, now = Date.now()): AwakeState {
  const until = s.awakeUntil !== null && s.awakeUntil > now ? s.awakeUntil : null
  return {
    until,
    scheduled: until !== null && until === s.awakeScheduleApplied,
    schedule: s.awakeSchedule
  }
}

/** A time a device asked for, kept within what /ct-awake allows; null for one already past. */
export function clampUntil(until: number | null, now = Date.now()): number | null {
  if (until === null || until <= now) return null
  return Math.min(until, now + AWAKE_MAX_MS)
}
