import type { HookEvent, RunningWork } from '../shared/types'

const MAX_LABEL = 200

interface BackgroundTask {
  id?: string
  type?: string
  status?: string
  description?: string
  command?: string
}

/** The background tasks a Stop hook says the session left running. */
export function backgroundWork(evt: HookEvent): RunningWork[] {
  const tasks = Array.isArray(evt.background_tasks)
    ? (evt.background_tasks as BackgroundTask[])
    : []
  return tasks
    .map((t) => ({
      kind: t.type || 'task',
      label: (t.command || t.description || '').split('\n')[0].slice(0, MAX_LABEL),
      since: null,
      ...(t.id ? { id: t.id } : {})
    }))
    .filter((w) => w.label)
}

/** A wakeup the session scheduled for itself, so it carries on later by itself. */
export interface Wakeup {
  at: number
  reason: string
}

/** A ScheduleWakeup call (its PostToolUse); null when the event is something else. */
export function scheduledWakeup(evt: HookEvent, now: number): { wakeup: Wakeup | null } | null {
  if (evt.tool_name !== 'ScheduleWakeup') return null
  const input = (evt.tool_input ?? {}) as {
    delaySeconds?: unknown
    reason?: unknown
    stop?: unknown
  }
  const delay = Number(input.delaySeconds)
  if (input.stop === true || !(delay > 0)) return { wakeup: null }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  return { wakeup: { at: now + delay * 1000, reason: reason || 'a scheduled check' } }
}

/** The pending wakeup as running work; one already due is gone. */
export function wakeupWork(w: Wakeup | null | undefined, now: number): RunningWork[] {
  if (!w || w.at <= now) return []
  const t = new Date(w.at)
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  return [{ kind: 'wakeup', label: `${w.reason} (at ${hm})`.slice(0, MAX_LABEL), since: null }]
}

/**
 * What keeps a tab busy outside a turn. The shell's own command is left out
 * while a Claude session runs: that command is the session.
 */
export function runningOf(
  claudeActive: boolean,
  shell: { command: string; since: number } | null,
  background: RunningWork[]
): RunningWork[] {
  const own =
    shell && !claudeActive
      ? [{ kind: 'shell', label: shell.command.slice(0, MAX_LABEL), since: shell.since }]
      : []
  return [...own, ...(claudeActive ? background : [])]
}
