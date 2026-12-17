import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  aggregateActivity,
  logFiles,
  mergeBlocks,
  migrateLegacyLog,
  parseBeats,
  workSpans,
  type RawEvent
} from './activity-log'

type Beat = RawEvent

const WORK = '/Users/rob/Dev/MendriX_Dev/mendrix-mobile-next'
const HOBBY = '/Users/rob/Dev/synthor'
const NOW = new Date(2026, 7, 12, 23, 0, 0).getTime()
const at = (h: number, min = 0): number => new Date(2026, 7, 12, h, min, 0).getTime() / 1000

/** Heartbeats every `stepMin` covering `minutes` from `fromHM`, one session. */
function beats(
  session: string,
  cwd: string,
  branch: string,
  fromHM: [number, number],
  minutes: number,
  stepMin = 2
): Beat[] {
  const start = at(fromHM[0], fromHM[1])
  const out: Beat[] = []
  for (let t = 0; t <= minutes; t += stepMin) out.push({ ts: start + t * 60, session, cwd, branch })
  return out
}

const report = (
  events: Beat[],
  coverage?: Parameters<typeof aggregateActivity>[1]['coverage']
): ReturnType<typeof aggregateActivity> =>
  aggregateActivity(events, { rangeDays: 7, coverage, nowMs: NOW })

describe('mergeBlocks', () => {
  it('bridges gaps up to the tolerance and drops what ended before `from`', () => {
    expect(
      mergeBlocks(
        [
          { start: 0, end: 100 },
          { start: 200, end: 300 },
          { start: 1000, end: 1100 }
        ],
        150
      )
    ).toEqual([
      { start: 0, end: 300 },
      { start: 1000, end: 1100 }
    ])
    expect(mergeBlocks([{ start: 0, end: 100 }], 0, 50)).toEqual([{ start: 50, end: 100 }])
    expect(mergeBlocks([{ start: 0, end: 100 }], 0, 100)).toEqual([])
  })
})

describe('aggregateActivity — workday length', () => {
  it('counts parallel sessions once', () => {
    const day = report([
      ...beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 120),
      ...beats('b', WORK, 'feature/MTX-2-y', [9, 0], 120)
    ]).days[0]
    // two tickets worked at the same time: 4h of effort, 2h of workday
    expect(day.totalHours).toBe(4)
    expect(day.workHours).toBe(2)
    expect(day.suggestedHours).toBe(2)
  })

  it('leaves personal projects out of the workday', () => {
    const day = report([
      ...beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 120),
      ...beats('b', HOBBY, 'feat/synth', [20, 0], 180)
    ]).days[0]
    expect(day.workHours).toBe(2)
    expect(day.suggestedHours).toBe(2)
    // hobby time is still tracked and shown, it just isn't part of the workday
    expect(day.totalHours).toBe(5)
    expect(day.lastTs).toBe(at(11))
  })

  it('bridges a short break but splits on a long one', () => {
    expect(
      report([
        ...beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 120),
        ...beats('b', WORK, 'bugfix/MTX-1-x', [11, 20], 100)
      ]).days[0].workHours
    ).toBe(4) // 09:00→13:00 whole, the 20-min break included
    expect(
      report([
        ...beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 120),
        ...beats('b', WORK, 'bugfix/MTX-1-x', [12, 15], 120),
        ...beats('c', WORK, 'bugfix/MTX-1-x', [20, 0], 30)
      ]).days[0].workHours
    ).toBe(4.5) // lunch and the evening off are not worked
  })

  it('bills an idle gap only up to the cap, but still bridges it', () => {
    // beats 30 min apart: 5 min of engaged time each, one 09:00→09:35 block
    const day = report(beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 60, 30)).days[0]
    expect(day.totalHours).toBe(0.17)
    expect(day.workHours).toBe(0.58)
  })
})

describe('aggregateActivity — idle tabs', () => {
  const beat = (event: string, h: number, min: number, session = 'idle'): Beat => ({
    ts: at(h, min),
    event,
    session,
    cwd: WORK,
    branch: 'bugfix/MTX-2-stale'
  })

  it('bills nothing for a tab that was only resumed and closed again', () => {
    // app launch resumes the tab, a restart ends and resumes it, quit ends it
    const r = report([
      beat('SessionStart', 9, 0),
      beat('SessionEnd', 9, 1),
      beat('SessionStart', 9, 3),
      beat('SessionEnd', 15, 45)
    ])
    expect(r.days).toEqual([])
  })

  it('still bills the lead-up to a prompt, but not the idle tail before quitting', () => {
    const r = report([
      beat('SessionStart', 9, 0),
      beat('UserPromptSubmit', 9, 2),
      beat('Stop', 9, 6),
      beat('SessionEnd', 12, 0)
    ])
    // 09:00→09:02 and 09:02→09:06; the Stop→SessionEnd stretch is not work
    expect(r.days[0].totalHours).toBe(0.1)
  })
})

describe('aggregateActivity — settled windows', () => {
  const events = [
    ...beats('a', WORK, 'bugfix/MTX-1-x', [9, 0], 240),
    ...beats('b', WORK, 'bugfix/MTX-1-x', [20, 0], 60)
  ]

  it('offers the whole day while nothing is settled', () => {
    const day = report(events).days[0]
    expect(day.settledToTs).toBe(0)
    expect(day.suggestedHours).toBe(5)
    expect(day.buckets[0].unsettledHours).toBe(day.buckets[0].hours)
  })

  it('offers only the work done after the settled window', () => {
    const day = report(events, { '2026-08-12': { fromTs: at(9), toTs: at(13), hours: 8 } }).days[0]
    expect(day.settledHours).toBe(8)
    expect(day.suggestedHours).toBe(1) // just the 20:00-21:00 stretch
    expect(day.buckets[0].hours).toBe(5)
    expect(day.buckets[0].unsettledHours).toBe(1)
  })

  it('has nothing left when the settled window covers the day', () => {
    const day = report(events, { '2026-08-12': { fromTs: at(9), toTs: at(22), hours: 8 } }).days[0]
    expect(day.suggestedHours).toBe(0)
    expect(day.buckets[0].unsettledHours).toBe(0)
  })

  it('does not re-open a settled day for a few stray minutes', () => {
    const day = report(events, {
      '2026-08-12': { fromTs: at(9), toTs: at(20, 55), hours: 8 }
    }).days[0]
    expect(day.suggestedHours).toBe(0)
    expect(day.buckets[0].unsettledHours).toBe(0.08)
  })
})

describe('workSpans', () => {
  it('spans the first to the last work activity, personal projects aside', () => {
    const spans = workSpans([
      ...beats('a', HOBBY, 'feat/synth', [7, 0], 30),
      ...beats('b', WORK, 'bugfix/MTX-1-x', [9, 0], 60),
      ...beats('c', WORK, 'master', [17, 0], 30),
      ...beats('d', HOBBY, 'feat/synth', [22, 0], 30)
    ])
    expect(spans['2026-08-12']).toEqual({ firstTs: at(9), lastTs: at(17, 30) })
  })
})

describe('aggregateActivity — which ticket the work was for', () => {
  const MASTER = { session: 's', cwd: WORK, branch: 'master' }
  const OTHER = '/Users/rob/Dev/MendriX_Dev/mendrix-tms'
  /** Tool beats every 2 min from h:min for `minutes`, with the same fields. */
  const work = (h: number, min: number, minutes: number, extra: Partial<Beat> = {}): Beat[] =>
    beats('s', WORK, 'master', [h, min], minutes).map((b) => ({
      ...b,
      event: 'PostToolUse',
      tool: 'Bash',
      ...extra
    }))
  const prompt = (h: number, min: number, extra: Partial<Beat> = {}): Beat => ({
    ...MASTER,
    ts: at(h, min),
    event: 'UserPromptSubmit',
    ...extra
  })
  /** hours per bucket key on the day */
  const hours = (events: Beat[]): Record<string, number> =>
    Object.fromEntries(report(events).days[0].buckets.map((b) => [b.key, b.hours]))
  // makes MTX a known ticket project, as any ticket branch in the log does
  const known = beats('k', WORK, 'bugfix/MTX-1-x', [6, 0], 2)

  it('bills a ticket acted on from master until the agent goes idle', () => {
    const h = hours([
      ...known,
      prompt(9, 0),
      { ...MASTER, ts: at(9, 1), event: 'PostToolUse', refs: ['MTX-5'], kind: 'act' },
      ...work(9, 2, 30),
      prompt(9, 40),
      ...work(9, 41, 10),
      // an hour away, then more work on master: the reference is gone
      prompt(11, 0),
      ...work(11, 1, 10)
    ])
    // 09:00→09:51 plus the 5-min tail before the 11:00 prompt
    expect(h['MTX-5']).toBe(0.88)
    expect(h['mendrix-mobile-next:master']).toBe(0.18)
  })

  it('keeps a ticket that was only looked up for that turn', () => {
    const h = hours([
      ...known,
      prompt(9, 0, { refs: ['MTX-6'], kind: 'turn' }),
      ...work(9, 1, 20),
      prompt(9, 30),
      ...work(9, 31, 20)
    ])
    expect(h['MTX-6']).toBe(0.43) // 09:00→09:21 plus the tail before the next prompt
    expect(h['mendrix-mobile-next:master']).toBe(0.35)
  })

  it('takes the branch of the folder a tool worked in, not the session folder', () => {
    const h = hours([
      prompt(9, 0),
      ...work(9, 1, 20, { dir: OTHER, branch: 'feature/MTX-7-y', tool: 'Edit' }),
      // web and MCP calls stay with where the agent was working
      ...work(9, 23, 10, { tool: 'WebFetch' }),
      { ...MASTER, ts: at(9, 36), event: 'Stop' }
    ])
    expect(h['MTX-7']).toBe(0.6)
    expect(h['mendrix-mobile-next:master']).toBeUndefined()
  })

  it('bills a subagent on its own timeline, under the main agent’s ticket by default', () => {
    const h = hours([
      ...known,
      prompt(9, 0, { refs: ['MTX-8'], kind: 'turn' }),
      ...work(9, 1, 20, { agent: 'a1' }),
      // a subagent that names its own ticket does not move the main agent
      ...work(9, 1, 20, { agent: 'a2', refs: ['MTX-9'], kind: 'act' }),
      ...work(9, 1, 20)
    ])
    expect(h['MTX-8']).toBeCloseTo(0.67, 1)
    expect(h['MTX-9']).toBeCloseTo(0.33, 1)
  })

  it('falls back to the tracked ticket, and leaves a branch the session moved off', () => {
    const h = hours([
      { ...prompt(9, 0), branch: 'bugfix/MTX-1-x', tracked: ['MTX-12'], left: ['MTX-1'] },
      ...work(9, 1, 20, { branch: 'bugfix/MTX-1-x' }),
      ...work(9, 23, 10)
    ])
    expect(h['MTX-12']).toBeCloseTo(0.55, 1)
    expect(h['MTX-1']).toBeUndefined()
  })

  it('keeps the session folder’s ticket while reading another repo’s main branch', () => {
    const h = hours([
      { ...prompt(9, 0), branch: 'bugfix/MTX-1-x' },
      ...work(9, 1, 20, { dir: OTHER, branch: 'develop', tool: 'Read' })
    ])
    expect(h['MTX-1']).toBe(0.35)
  })

  it('bills no ticket for a personal project, even when the session is tracked', () => {
    const h = hours([
      { ...prompt(9, 0), cwd: HOBBY, branch: 'main', tracked: ['MTX-12'] },
      ...beats('s', HOBBY, 'main', [9, 1], 20).map((b) => ({ ...b, event: 'PostToolUse' }))
    ])
    expect(h['MTX-12']).toBeUndefined()
    expect(h['synthor:main']).toBe(0.35)
  })

  it('does not leave a ticket the session was tracked under again', () => {
    const h = hours([
      { ...prompt(9, 0), branch: 'bugfix/MTX-1-x', tracked: ['MTX-1', 'MTX-2'], left: ['MTX-1'] },
      ...work(9, 1, 20, { branch: 'bugfix/MTX-1-x' })
    ])
    expect(h['MTX-1']).toBe(0.35)
  })

  it('ignores KEY-1 shapes that are not ticket projects', () => {
    const h = hours([...known, prompt(9, 0, { refs: ['UTF-8'], kind: 'turn' }), ...work(9, 1, 10)])
    expect(h['UTF-8']).toBeUndefined()
  })

  it('keeps the time across a switch of ticket', () => {
    const h = hours([
      ...work(9, 0, 10, { branch: 'bugfix/MTX-1-x' }),
      ...work(9, 12, 10, { branch: 'bugfix/MTX-2-x' })
    ])
    expect((h['MTX-1'] ?? 0) + (h['MTX-2'] ?? 0)).toBeCloseTo(0.37, 1)
  })
})

describe('parseBeats', () => {
  it('reads old and new lines and skips broken ones', () => {
    const beats = parseBeats(
      [
        '{"ts":1,"session":"s","cwd":"/a","branch":"main"}',
        '{"ts":2,"event":"PostToolUse","session":"s","cwd":"/a","agent":"x","dir":"/b","branch":"f","refs":["MTX-1",3],"kind":"act"}',
        '{"ts":3,"sess',
        ''
      ].join('\n')
    )
    expect(beats).toHaveLength(2)
    expect(beats[1]).toMatchObject({ agent: 'x', dir: '/b', refs: ['MTX-1'], kind: 'act' })
  })
})

describe('log files', () => {
  it('moves the single legacy log into month files and reads only the months asked for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-log-'))
    try {
      const legacy = join(dir, 'activity-hours.jsonl')
      const months = join(dir, 'activity-hours')
      const nov = new Date(2026, 10, 30, 12).getTime() / 1000
      const dec = new Date(2026, 11, 1, 12).getTime() / 1000
      writeFileSync(
        legacy,
        `{"ts":${nov},"session":"s","cwd":"/a","branch":"m"}\n{"ts":${dec},"session":"s","cwd":"/a","branch":"m"}\n`
      )
      expect(logFiles(undefined, months, legacy)).toEqual([legacy])
      await migrateLegacyLog(months, legacy)
      expect(readdirSync(dir).sort()).toEqual(['activity-hours'])
      expect(readdirSync(months).sort()).toEqual(['2026-11.jsonl', '2026-12.jsonl'])
      expect(parseBeats(readFileSync(join(months, '2026-12.jsonl'), 'utf8'))[0].ts).toBe(dec)
      expect(logFiles('2026-12-01', months, legacy)).toEqual([join(months, '2026-12.jsonl')])
      // nothing left to move: a second run is a no-op
      await migrateLegacyLog(months, legacy)
      expect(
        readFileSync(join(months, '2026-11.jsonl'), 'utf8').split('\n').filter(Boolean)
      ).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
