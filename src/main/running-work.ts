import type { HookEvent, RunningWork } from '../shared/types'
import type { MonitorRun } from './restore-notes'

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

/** What a background session had running when the app quit. */
export interface SavedWork {
  work: RunningWork[]
  wakeup: Wakeup | null
}

/** What of that still counts; `tasks` is how many tasks its job says it runs, null when unknown. */
export function restoredWork(saved: SavedWork, tasks: number | null, now: number): RunningWork[] {
  const work = saved.work.filter((w) => w.kind !== 'wakeup' && (w.kind === 'shell' || tasks !== 0))
  return [...work, ...wakeupWork(saved.wakeup, now)]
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

/** A Monitor call that started one (its PostToolUse); null when the event is something else. */
export function startedMonitor(evt: HookEvent, now: number): MonitorRun | null {
  if (evt.tool_name !== 'Monitor') return null
  const input = (evt.tool_input ?? {}) as { command?: unknown; description?: unknown; ws?: unknown }
  const res = (evt.tool_response ?? {}) as { taskId?: unknown; timeoutMs?: unknown }
  if (typeof res.taskId !== 'string') return null
  const command =
    typeof input.command === 'string'
      ? input.command
      : input.ws
        ? `WebSocket ${JSON.stringify(input.ws)}`
        : null
  if (!command) return null
  return {
    id: res.taskId,
    description: typeof input.description === 'string' ? input.description : command,
    command,
    startedAt: now,
    limitMs: typeof res.timeoutMs === 'number' && res.timeoutMs > 0 ? res.timeoutMs : null
  }
}

/** The monitors a Stop hook still lists, with what is known of how they started. */
export function stillRunning(
  known: Map<string, MonitorRun> | undefined,
  tasks: unknown[]
): Map<string, MonitorRun> {
  const out = new Map<string, MonitorRun>()
  for (const t of tasks as BackgroundTask[]) {
    if (t.type !== 'monitor' || !t.id) continue
    const run = known?.get(t.id)
    const what = t.command || t.description
    if (run) out.set(t.id, run)
    else if (what) {
      out.set(t.id, {
        id: t.id,
        description: t.description || what,
        command: what,
        startedAt: null,
        limitMs: null
      })
    }
  }
  return out
}
