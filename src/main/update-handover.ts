import type { TabId } from '../shared/types'
import type { MoveResult } from './session-move'
import { restoreNote, type RestoreNotes } from './restore-notes'
import type { WorkingTab } from './status-server'

/** Each move starts a claude process; at once they are a burst of sockets that
 *  can hang the macOS network stack (as with ReviveQueue). */
const MOVE_GAP_MS = 3_000
/** the windows save their tabs a moment after a change */
const SAVE_MS = 700

export interface HandoverDeps {
  working: () => WorkingTab[]
  move: (tab: WorkingTab) => Promise<MoveResult>
  /** put a moved session back in its tab, which stays open after all */
  reattach: (tabId: TabId, jobId: string) => void
  notes: Pick<RestoreNotes, 'add'>
  /** sessions that would be cut off: restart anyway? */
  confirm: (stuck: { name: string; reason: string }[]) => Promise<boolean>
  progress: (text: string | null) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
}

/**
 * Before an update's restart: sessions at work go on in the background, and the
 * next run attaches their tabs to them. Resolves whether the restart may go on.
 */
export async function handOverSessions(d: HandoverDeps): Promise<boolean> {
  const tabs = d.working()
  if (tabs.length === 0) return true
  let done = 0
  const show = (): void => d.progress(`Moving working sessions: ${done} of ${tabs.length}`)
  show()
  const results = await Promise.all(
    tabs.map(async (tab, i) => {
      await d.sleep(i * MOVE_GAP_MS)
      const res = await d
        .move(tab)
        .catch((err): MoveResult => ({ ok: false, reason: String(err?.message ?? err) }))
      if (res.ok) {
        const note = restoreNote({ how: 'moved', ...tab, commands: [] }, d.now())
        const n = tab.monitors.length
        if (note) d.notes.add(res.sessionId, note, n, tab.busy, n === 0)
      }
      done++
      show()
      return { tab, res }
    })
  )
  const stuck = results.flatMap(({ tab, res }) => (res.ok ? [] : [{ tab, reason: res.reason }]))
  if (stuck.length > 0) {
    d.progress(null)
    if (!(await d.confirm(stuck.map((s) => ({ name: s.tab.name, reason: s.reason }))))) {
      for (const { tab, res } of results) if (res.ok) d.reattach(tab.tabId, res.jobId)
      return false
    }
    for (const { tab } of stuck) {
      const note = restoreNote({ how: 'resumed', ...tab }, d.now())
      if (note) d.notes.add(tab.sessionId, note)
    }
  }
  d.progress('Restarting…')
  await d.sleep(SAVE_MS)
  return true
}
