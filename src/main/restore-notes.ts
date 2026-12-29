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

const EXIT_CODE_LOST =
  'A command that was already running when the session moved reports exit code -1 when it ends, ' +
  'whatever its real result was: judge it by its output.'

/** Tells a moved session what the exit code in a command's notification is worth. */
export function exitCodeReply(evt: HookEvent, moved: boolean): Record<string, unknown> | null {
  if (!moved || evt.hook_event_name !== 'UserPromptSubmit') return null
  const prompt = typeof evt.prompt === 'string' ? evt.prompt : ''
  if (!prompt.includes('<task-notification>') || !prompt.includes('(exit code -1)')) return null
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: `claude-term moved this session to the background for an update. ${EXIT_CODE_LOST}`
    }
  }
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
  if (stopped.length === 0 && !c.busy) return null
  const parts = [
    c.how === 'moved'
      ? 'claude-term moved this session to the background for an update; it keeps running there.'
      : `claude-term restarted for an update, which stopped this session${c.busy ? ' in the middle of its work' : ''}.`
  ]
  if (stopped.length > 0) {
    parts.push(
      `This was stopped at ${clock(now)}:\n${stopped.join('\n')}`,
      'Start these again now, before anything else; leave out only what already runs again or is ' +
        'no longer needed. A wait for a set time gets only the time that was left; a wait for a ' +
        'fixed moment or for an event starts again as it was.'
    )
  }
  if (c.how === 'moved' && c.busy) parts.push(EXIT_CODE_LOST)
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

const NOT_STARTED =
  'You did not start the monitors below again. Start them now, or say in one line why they are ' +
  'not needed any more.'

interface Waiting {
  note: string
  at: number
  /** monitors the session has not started again yet */
  monitors: number
  /** it works on: a prompt would wait until its turn is over */
  busy: boolean
  /** it read the note with a tool result, which it may have passed over */
  told?: boolean
  /** good to know, but not worth a turn of its own */
  fyi?: boolean
}

/** Notes waiting for their session, by session id; kept in a file over the restart. */
export class RestoreNotes {
  private notes: Record<string, Waiting> = {}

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

  add(sessionId: string, note: string, monitors = 0, busy = true, fyi = false): void {
    this.notes[sessionId] = { note, at: this.now(), monitors, busy, fyi }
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

  /** The note of a session that waits for a prompt, once. */
  takeIdle(sessionId: string): string | null {
    return this.notes[sessionId]?.busy ? null : this.take(sessionId)
  }

  /** The note to send as a prompt, once. */
  takePrompt(sessionId: string): string | null {
    return this.notes[sessionId]?.fyi ? null : this.take(sessionId)
  }

  /**
   * A working session reads its note with its next tool result. Monitors it has
   * not started again when it wants to stop are asked for once more.
   */
  hookReply(evt: HookEvent): Record<string, unknown> | null {
    const n = evt.session_id && !evt.agent_id ? this.notes[evt.session_id] : undefined
    if (!n) return null
    if (evt.hook_event_name === 'Stop') {
      if (n.fyi) return null
      const note = this.take(evt.session_id)
      return { decision: 'block', reason: n.told ? `${NOT_STARTED}\n\n${note}` : note }
    }
    if (evt.hook_event_name !== 'PostToolUse') return null
    if (evt.tool_name === 'Monitor' && --n.monitors <= 0) {
      this.take(evt.session_id)
      return null
    }
    if (n.told) return null
    n.told = true
    if (n.monitors <= 0) this.take(evt.session_id)
    else this.save()
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: n.note } }
  }

  private save(): void {
    try {
      writeFileSync(this.file(), JSON.stringify(this.notes))
    } catch {
      /* best effort */
    }
  }
}
