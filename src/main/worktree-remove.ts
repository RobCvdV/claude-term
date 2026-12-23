import { type BrowserWindow, dialog, Menu } from 'electron'
import { basename } from 'path'
import { sessionStage } from '../shared/session-stage'
import { nameOf } from '../shared/status-folders'
import type { BoardWorktree, CloseAnswer, TabStatus } from '../shared/types'
import type { ActionResult } from './board-actions'
import { removeWorktree } from './work-start'
import { setOf } from './worktree-set'
import {
  diskUse,
  removedDir,
  settledWork,
  tabIn,
  worktreeOf,
  type WorktreeWork
} from './worktree-work'

const LOST =
  'Its folder goes with everything in it, also builds, node_modules and other files git ignores.' +
  ' Branches and their commits stay in the repo.'

export interface CloseOffer {
  root: string
  name: string
  /** nothing in it is lost or still needed when it goes with the tab */
  removable: boolean
  why: string
}

/** Whether a closing tab's worktree can go with it. */
export function closeVerdict(
  tab: TabStatus,
  all: readonly TabStatus[],
  dir: string,
  queued: number,
  heldBy: string | null,
  work: WorktreeWork
): { removable: boolean; why: string } {
  const other = tabIn(all, dir, tab.tabId)
  const now = sessionStage(tab)
  if (now.stage === 'working') return { removable: false, why: now.why }
  if (queued) return { removable: false, why: 'a prompt is waiting to be sent' }
  const name = other ? other.sessionName || nameOf(other.cwd) : heldBy
  if (name) return { removable: false, why: `"${name}" works in it too` }
  return { removable: work.stage === 'done', why: work.why }
}

/** What to say about the worktree of a closing tab; null when it isn't in one. */
export async function closeOffer(
  tab: TabStatus,
  snapshots: () => readonly TabStatus[],
  queued: number,
  heldBy: (dir: string) => string | null
): Promise<CloseOffer | null> {
  const root = worktreeOf(tab.cwd)
  if (!root) return null
  const work = await settledWork(root, 2_000)
  const dir = removedDir(root)
  const all = snapshots()
  const now = all.find((s) => s.tabId === tab.tabId) ?? tab
  return {
    root,
    name: setOf(root) ? basename(dir) : nameOf(root),
    ...closeVerdict(now, all, dir, queued, heldBy(dir), work)
  }
}

const stays = (offer: CloseOffer): string => `${offer.name} stays: ${offer.why}.`

/**
 * Ask before a tab in a worktree closes; `confirm` is what closing any tab like
 * it asks. `look` is asked again before a removal: a tab can get new work while
 * the question is open.
 */
export async function askClose(
  win: BrowserWindow,
  look: () => Promise<CloseOffer | null>,
  confirm: string | null
): Promise<CloseAnswer> {
  const offer = await look()
  if (!offer?.removable) {
    if (!confirm) return 'close'
    const [message, ...rest] = confirm.split('\n\n')
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Cancel', 'Close Tab'],
      defaultId: 1,
      cancelId: 0,
      message,
      detail: [...rest, offer && stays(offer)].filter(Boolean).join('\n\n')
    })
    return response === 1 ? 'close' : 'cancel'
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    // Enter never deletes
    buttons: ['Close Tab', 'Close and Remove', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `Close the tab and remove ${offer.name} too?`,
    detail: `It is done: ${offer.why}.\n\n${LOST} The conversation can't be resumed in it any more.`
  })
  if (response !== 1) return response === 0 ? 'close' : 'cancel'
  const now = await look()
  if (now?.removable) return 'remove'
  void dialog.showMessageBox(win, {
    type: 'info',
    message: 'The tab was not closed',
    detail: now ? stays(now) : 'It moved to another folder.'
  })
  return 'cancel'
}

const nameIn = (wt: BoardWorktree): string =>
  `${setOf(wt.root) ? nameOf(wt.root) : wt.repo} / ${wt.branch || 'no branch'}`

const gb = (kb: number): string =>
  kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.ceil(kb / 1024)} MB`

function ago(at: number, now: number): string {
  const days = Math.floor((now - at) / 86_400_000)
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}

/** "next-4 / fix/x — PR #12 merged · 3 days ago · 1.2 GB" */
export function worktreeLabel(wt: BoardWorktree, kb: number | undefined, now = Date.now()): string {
  const parts = [
    wt.inUse ? 'in use' : wt.why,
    wt.spare && 'kept ready for new work',
    wt.lastUsed && ago(wt.lastUsed, now),
    kb && gb(kb)
  ]
  return `${nameIn(wt)} — ${parts.filter(Boolean).join(' · ')}`
}

/** What "remove all" takes: finished, in no session, and not the one kept ready. */
export const removableAll = (worktrees: readonly BoardWorktree[]): BoardWorktree[] =>
  worktrees.filter((wt) => wt.done && !wt.inUse && !wt.spare)

/** Remove each one that is still as free as when it was picked; what stayed, and why. */
export async function removeAll(
  list: readonly BoardWorktree[],
  look: (root: string) => Promise<BoardWorktree | null>
): Promise<string[]> {
  const failed: string[] = []
  for (const wt of list) {
    const now = await look(wt.root)
    const changed = !now
      ? 'it is gone'
      : now.inUse
        ? 'a session works in it now'
        : wt.done && !now.done
          ? now.why
          : null
    const res = changed ? { ok: false, error: changed } : await removeWorktree(wt.root)
    if (!res.ok) failed.push(`${nameIn(wt)}: ${res.error}`)
  }
  return failed
}

let busy = false

/** The worktrees, to remove some: one menu or removal at a time. */
export async function worktreeMenu(
  win: BrowserWindow | null,
  board: WorktreeSource
): Promise<ActionResult> {
  if (!win || busy) return { ok: false }
  busy = true
  try {
    return await pickAndRemove(win, board)
  } finally {
    busy = false
  }
}

export interface WorktreeSource {
  worktreesNow: () => Promise<BoardWorktree[]>
  worktreeNow: (root: string) => Promise<BoardWorktree | null>
  replan: () => void
}

/** Finished ones first, then the longest unused. */
async function pickAndRemove(win: BrowserWindow, board: WorktreeSource): Promise<ActionResult> {
  const worktrees = await board.worktreesNow()
  if (!worktrees.length) return { ok: false }
  const dirOf = (wt: BoardWorktree): string => removedDir(wt.root)
  const use = await diskUse(worktrees.map(dirOf), 1_000)
  const label = (wt: BoardWorktree): string => worktreeLabel(wt, use.get(dirOf(wt)))
  const sum = (list: BoardWorktree[]): string => {
    const known = list.map((wt) => use.get(dirOf(wt)))
    if (known.some((kb) => !kb)) return ''
    return ` (${gb(known.reduce((a: number, kb) => a + kb!, 0))})`
  }
  const sorted = [...worktrees].sort(
    (a, b) => Number(b.done) - Number(a.done) || (a.lastUsed ?? 0) - (b.lastUsed ?? 0)
  )
  const all = removableAll(sorted)
  const list = await new Promise<BoardWorktree[]>((resolve) => {
    const template: Electron.MenuItemConstructorOptions[] = sorted.map((wt) => ({
      label: `Remove ${label(wt)}`,
      enabled: !wt.inUse && !wt.dirty,
      click: () => resolve([wt])
    }))
    if (all.length > 1) {
      template.unshift(
        { label: `Remove all ${all.length} finished${sum(all)}…`, click: () => resolve(all) },
        { type: 'separator' }
      )
    }
    // on macOS the close callback can fire before the item's click
    Menu.buildFromTemplate(template).popup({
      window: win,
      callback: () => setTimeout(() => resolve([]), 200)
    })
  })
  if (!list.length) return { ok: false }
  const open = list.length === 1 && !list[0].done
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Cancel', 'Remove'],
    defaultId: 0,
    cancelId: 0,
    message:
      list.length > 1
        ? `Remove ${list.length} worktrees${sum(list)}?`
        : `Remove ${nameIn(list[0])}?`,
    detail: [
      list.length > 1
        ? list.map(label).join('\n')
        : open && `Its work still looks open: ${list[0].why}.`,
      LOST
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  if (response !== 1) return { ok: false }
  const failed = await removeAll(list, board.worktreeNow)
  board.replan()
  return failed.length ? { ok: false, error: failed.join('; ') } : { ok: true }
}
