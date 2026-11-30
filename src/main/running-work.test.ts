import { describe, expect, it } from 'vitest'
import type { HookEvent } from '../shared/types'
import { backgroundWork, runningOf, scheduledWakeup, wakeupWork } from './running-work'

describe('backgroundWork', () => {
  it('names a task by its command, else its description', () => {
    const evt = {
      hook_event_name: 'Stop',
      background_tasks: [
        {
          type: 'shell',
          status: 'running',
          description: 'dev server',
          command: 'npm run dev\n# more'
        },
        { type: 'monitor', status: 'running', description: 'watch the agent job' },
        { type: 'shell', status: 'running', description: '' }
      ]
    }
    expect(backgroundWork(evt)).toEqual([
      { kind: 'shell', label: 'npm run dev', since: null },
      { kind: 'monitor', label: 'watch the agent job', since: null }
    ])
    expect(backgroundWork({ hook_event_name: 'Stop' })).toEqual([])
  })
})

describe('runningOf', () => {
  const shell = { command: 'npm run dev', since: 5 }
  const bg = [{ kind: 'monitor', label: 'watch', since: null }]

  it('shows the shell command in a plain terminal', () => {
    expect(runningOf(false, shell, bg)).toEqual([{ kind: 'shell', label: 'npm run dev', since: 5 }])
  })

  it('shows background tasks, not the claude command itself, while a session runs', () => {
    expect(runningOf(true, { command: 'claude', since: 1 }, bg)).toEqual(bg)
    expect(runningOf(true, null, [])).toEqual([])
  })
})

describe('scheduled wakeups', () => {
  const at = new Date(2026, 10, 30, 14, 0).getTime()
  const call = (tool_input: Record<string, unknown>): HookEvent => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'ScheduleWakeup',
    tool_input
  })

  it('reads a ScheduleWakeup call, and a stop clears it', () => {
    expect(scheduledWakeup({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, at)).toBeNull()
    expect(scheduledWakeup(call({ delaySeconds: 300, reason: 'watching CI run' }), at)).toEqual({
      wakeup: { at: at + 300_000, reason: 'watching CI run' }
    })
    expect(scheduledWakeup(call({ stop: true }), at)).toEqual({ wakeup: null })
  })

  it('shows a pending wakeup as running work, with its time', () => {
    const wakeup = { at: at + 300_000, reason: 'watching CI run' }
    expect(wakeupWork(wakeup, at)).toEqual([
      { kind: 'wakeup', label: 'watching CI run (at 14:05)', since: null }
    ])
    expect(wakeupWork(wakeup, at + 300_000)).toEqual([])
    expect(wakeupWork(null, at)).toEqual([])
  })
})
