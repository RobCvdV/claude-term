import { describe, expect, it } from 'vitest'
import { handOverSessions, type HandoverDeps } from './update-handover'
import type { MoveResult } from './session-move'
import type { WorkingTab } from './status-server'

const tab = (id: string, extra: Partial<WorkingTab> = {}): WorkingTab => ({
  tabId: id,
  sessionId: `s-${id}`,
  name: id,
  busy: true,
  monitors: [],
  commands: [],
  ...extra
})
const monitor = { id: 'm', description: 'ci', command: 'watch ci', startedAt: 0, limitMs: null }

function setup(
  tabs: WorkingTab[],
  move: (t: WorkingTab) => MoveResult,
  confirm = true
): { deps: HandoverDeps; log: string[]; notes: Record<string, string> } {
  const log: string[] = []
  const notes: Record<string, string> = {}
  return {
    log,
    notes,
    deps: {
      working: () => tabs,
      move: async (t) => move(t),
      reattach: (tabId, jobId) => log.push(`reattach ${tabId} ${jobId}`),
      notes: { add: (id, note) => (notes[id] = note) },
      confirm: async (stuck) => {
        log.push(`confirm ${stuck.map((s) => `${s.name}: ${s.reason}`).join(', ')}`)
        return confirm
      },
      progress: (text) => log.push(`progress ${text}`),
      now: () => 60_000,
      sleep: async () => {}
    }
  }
}
const moved = (t: WorkingTab): MoveResult => ({
  ok: true,
  jobId: `j-${t.tabId}`,
  sessionId: `new-${t.tabId}`
})

describe('handOverSessions', () => {
  it('goes straight on when nothing is working', async () => {
    const s = setup([], moved)
    expect(await handOverSessions(s.deps)).toBe(true)
    expect(s.log).toEqual([])
  })

  it('leaves no note for an idle session that lost nothing', async () => {
    const s = setup(
      [tab('a', { busy: false }), tab('b', { monitors: [monitor], busy: false })],
      moved
    )
    expect(await handOverSessions(s.deps)).toBe(true)
    expect(Object.keys(s.notes)).toEqual(['new-b'])
    expect(s.notes['new-b']).toContain('watch ci')
    expect(s.log.at(-1)).toBe('progress Restarting…')
  })

  it('puts the moved ones back when the developer waits after all', async () => {
    const s = setup(
      [tab('a'), tab('b')],
      (t) => (t.tabId === 'b' ? { ok: false, reason: 'it waits for your answer' } : moved(t)),
      false
    )
    expect(await handOverSessions(s.deps)).toBe(false)
    expect(s.log.slice(-2)).toEqual(['confirm b: it waits for your answer', 'reattach a j-a'])
    expect(Object.keys(s.notes)).toEqual(['new-a'])
  })

  it('restarting anyway tells the cut-off session what it was doing', async () => {
    const s = setup([tab('a', { commands: ['npm run dev'] })], () => {
      throw new Error('gone')
    })
    expect(await handOverSessions(s.deps)).toBe(true)
    expect(s.notes['s-a']).toContain('npm run dev')
  })
})
