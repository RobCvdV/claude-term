import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { HookEvent } from '../shared/types'
import { exitCodeReply, restoreNote, RestoreNotes, type MonitorRun } from './restore-notes'

const at = (h: number, m: number): number => new Date(2026, 11, 29, h, m).getTime()
const timer: MonitorRun = {
  id: 'b1',
  description: 'half an hour',
  command: 'sleep 1800; echo done',
  startedAt: at(12, 0),
  limitMs: 40 * 60_000
}

describe('restoreNote', () => {
  it('gives the times a session needs to shorten a wait', () => {
    const note = restoreNote(
      { how: 'moved', busy: false, monitors: [timer], commands: [] },
      at(12, 20)
    )
    expect(note).toContain(
      '- Monitor "half an hour" (started 12:00, 20 minutes ago; time limit 40 minutes): sleep 1800; echo done'
    )
    expect(note).toContain('stopped at 12:20')
    expect(note).toContain('Nothing else is asked of you now.')
  })

  it('has nothing to say to a session that lost nothing', () => {
    expect(restoreNote({ how: 'moved', busy: false, monitors: [], commands: [] }, 0)).toBeNull()
    expect(restoreNote({ how: 'resumed', busy: false, monitors: [], commands: [] }, 0)).toBeNull()
  })

  it('tells a session that worked on not to trust exit code -1', () => {
    const note = restoreNote({ how: 'moved', busy: true, monitors: [], commands: [] }, 0)
    expect(note).toContain('exit code -1')
    expect(note).not.toContain('Start these again')
  })

  it('tells a session that was cut off to check its last step', () => {
    const note = restoreNote(
      { how: 'resumed', busy: true, monitors: [], commands: ['npm run dev'] },
      at(9, 5)
    )
    expect(note).toContain('in the middle of its work')
    expect(note).toContain('- Background command: npm run dev')
    expect(note).toContain('Check what your last step already did')
  })
})

describe('RestoreNotes', () => {
  const file = (): string => join(mkdtempSync(join(tmpdir(), 'ct-notes-')), 'notes.json')

  it('survives a restart and is given once', () => {
    const f = file()
    new RestoreNotes(() => f).add('s1', 'hello')
    const next = new RestoreNotes(() => f)
    next.load()
    expect(next.take('s2')).toBeNull()
    expect(next.take('s1')).toBe('hello')
    expect(next.take('s1')).toBeNull()
    const third = new RestoreNotes(() => f)
    third.load()
    expect(third.take('s1')).toBeNull()
  })

  it('drops a note from long ago', () => {
    const f = file()
    new RestoreNotes(
      () => f,
      () => 0
    ).add('s1', 'old')
    const next = new RestoreNotes(() => f)
    next.load()
    expect(next.take('s1')).toBeNull()
  })

  it('goes with the main session’s next tool result, not a subagent’s', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello')
    const evt = { hook_event_name: 'PostToolUse', session_id: 's1' }
    expect(notes.hookReply({ ...evt, agent_id: 'a1' })).toBeNull()
    expect(notes.hookReply({ ...evt, hook_event_name: 'PreToolUse' })).toBeNull()
    expect(notes.hookReply(evt)).toEqual({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'hello' }
    })
    expect(notes.hookReply(evt)).toBeNull()
  })

  const evt = (hook_event_name: string, tool_name?: string): HookEvent => ({
    hook_event_name,
    session_id: 's1',
    tool_name
  })

  it('asks once more for a monitor the session did not start again', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello', 1)
    expect(notes.hookReply(evt('PostToolUse', 'Bash'))).not.toBeNull()
    expect(notes.hookReply(evt('PostToolUse', 'Bash'))).toBeNull()
    const again = notes.hookReply(evt('Stop'))
    expect(again?.decision).toBe('block')
    expect(again?.reason).toMatch(/did not start.*hello/s)
    expect(notes.hookReply(evt('Stop'))).toBeNull()
  })

  it('leaves a session alone that started all of them again', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello', 2)
    notes.hookReply(evt('PostToolUse', 'Bash'))
    notes.hookReply(evt('PostToolUse', 'Monitor'))
    notes.hookReply(evt('PostToolUse', 'Monitor'))
    expect(notes.hookReply(evt('Stop'))).toBeNull()
  })

  it('is no prompt for a session that is still working', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello', 1, true)
    notes.add('s2', 'hello', 1, false)
    expect(notes.takeIdle('s1')).toBeNull()
    expect(notes.takeIdle('s2')).toBe('hello')
  })

  it('reaches a session that wants to stop before it read its note', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello', 1)
    expect(notes.hookReply(evt('Stop'))).toEqual({ decision: 'block', reason: 'hello' })
  })

  it('costs no extra turn when it is only good to know', () => {
    const f = file()
    const notes = new RestoreNotes(() => f)
    notes.add('s1', 'hello', 0, true, true)
    expect(notes.hookReply(evt('Stop'))).toBeNull()
    expect(notes.takePrompt('s1')).toBeNull()
    expect(JSON.stringify(notes.hookReply(evt('PostToolUse')))).toContain('hello')
    expect(notes.hookReply(evt('PostToolUse'))).toBeNull()
  })
})

describe('exitCodeReply', () => {
  const ended = (code: number, name = 'UserPromptSubmit'): HookEvent => ({
    hook_event_name: name,
    prompt: `<task-notification> <summary>Background command "x" completed (exit code ${code})</summary>`
  })

  it('explains a lost exit code to a moved session only', () => {
    expect(JSON.stringify(exitCodeReply(ended(-1), true))).toContain('judge it by its output')
    expect(exitCodeReply(ended(-1), false)).toBeNull()
    expect(exitCodeReply(ended(1), true)).toBeNull()
  })

  it('leaves a prompt alone that only mentions one', () => {
    const typed = { hook_event_name: 'UserPromptSubmit', prompt: 'why (exit code -1)?' }
    expect(exitCodeReply(typed, true)).toBeNull()
  })
})
