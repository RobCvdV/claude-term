import { readFileSync, writeFileSync } from 'fs'
import type { HookEvent } from '../shared/types'

/** A monitor a session has running (its Monitor tool). */
export interface MonitorRun {
  id: string
  description: string
  command: string
  startedAt: number | null
  /** it ends by itself after this long */
  limitMs: number | null
}

export interface CutOff {
  /** `moved`: it went on in the background. `resumed`: it was stopped and resumed. */
  how: 'moved' | 'resumed'
  /** in the middle of a turn */
  busy: boolean
  monitors: MonitorRun[]
  /** background commands that stopped too (`resumed` only) */
  commands: string[]
}

const clock = (at: number): string => {
  const t = new Date(at)
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
}
const minutes = (ms: number): string => {
  const n = Math.round(ms / 60_000)
  return n < 1 ? 'less than a minute' : `${n} minute${n === 1 ? '' : 's'}`
}

function monitorLine(m: MonitorRun, now: number): string {
  const facts = [
    m.startedAt ? `started ${clock(m.startedAt)}, ${minutes(now - m.startedAt)} ago` : null,
    m.limitMs ? `time limit ${minutes(m.limitMs)}` : null
  ].filter(Boolean)
  return `- Monitor "${m.description}"${facts.length ? ` (${facts.join('; ')})` : ''}: ${m.command}`
}

/** What a session is told about the restart; null when it lost nothing. */
export function restoreNote(c: CutOff, now: number): string | null {
  const stopped = [
    ...c.monitors.map((m) => monitorLine(m, now)),
    ...c.commands.map((cmd) => `- Background command: ${cmd}`)
  ]
  if (stopped.length === 0 && (c.how === 'moved' || !c.busy)) return null
  const parts = [
    c.how === 'moved'
      ? 'claude-term restarted for an update and moved this session to the background, where it kept running.'
      : `claude-term restarted for an update, which stopped this session${c.busy ? ' in the middle of its work' : ''}.`
  ]
  if (stopped.length > 0) {
    parts.push(
      `This was stopped at ${clock(now)}:\n${stopped.join('\n')}`,
      'Start again what is still needed. A wait for a set time gets only the time that was left; ' +
        'a wait for a fixed moment or for an event can start again as it was.'
    )
  }
  if (c.how === 'resumed' && c.busy) {
    parts.push(
      'Check what your last step already did before you do it again, then carry on. ' +
        'If you were waiting for an answer from the user, ask again.'
    )
  } else {
    parts.push(c.busy ? 'Then carry on with your work.' : 'Nothing else is asked of you now.')
  }
  return parts.join('\n\n')
}

/** a note this old says nothing about what a session is doing now */
const MAX_AGE_MS = 24 * 3_600_000

/** Notes waiting for their session, by session id; kept in a file over the restart. */
export class RestoreNotes {
  private notes: Record<string, { note: string; at: number }> = {}

  constructor(
    private readonly file: () => string,
    private readonly now: () => number = Date.now
  ) {}

  /** Read what the previous run left. */
  load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as RestoreNotes['notes']
      for (const [id, n] of Object.entries(raw)) {
        if (typeof n?.note === 'string' && this.now() - n.at < MAX_AGE_MS) this.notes[id] = n
      }
    } catch {
      /* none left */
    }
  }

  add(sessionId: string, note: string): void {
    this.notes[sessionId] = { note, at: this.now() }
    this.save()
  }

  /** The session's note, once. */
  take(sessionId: string | null | undefined): string | null {
    const n = sessionId ? this.notes[sessionId] : undefined
    if (!sessionId || !n) return null
    delete this.notes[sessionId]
    this.save()
    return n.note
  }

  /** A working session reads its note with its next tool result. */
  hookReply(evt: HookEvent): Record<string, unknown> | null {
    if (evt.hook_event_name !== 'PostToolUse' || evt.agent_id) return null
    const note = this.take(evt.session_id)
    if (!note) return null
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } }
  }

  private save(): void {
    try {
      writeFileSync(this.file(), JSON.stringify(this.notes))
    } catch {
      /* best effort */
    }
  }
}
