import type { TabId } from '../../shared/types'
import { focusTerm, visibleScreen } from './term-registry'
import { uiKeysOwner } from './ui-keys'

// `/model <name>` also changes the default for every new session. Only the
// `/model` menu can switch one session (its `s` key), so that menu is driven.

const FOOTER = 's to use this session only'
const ROW = /^\s*(❯\s*)?(?:\d+\.|[▸▾])\s+(\S.*)$/
const UP = '\x1b[A'
const DOWN = '\x1b[B'

const POLL_MS = 40
const OPEN_MS = 5000
const STEP_MS = 1000
const MAX_STEPS = 30

export interface ModelMenu {
  /** the menu's rows, top first */
  labels: string[]
  /** index of the row the cursor is on, -1 when none is */
  cursor: number
}

/** Claude Code's open `/model` menu on a screen, or null when it isn't there. */
export function readModelMenu(screen: string[]): ModelMenu | null {
  const rows = screen.filter((r) => r.trim())
  // only at the very bottom: the same text higher up is part of the conversation
  const foot = rows
    .slice(-4)
    .map((r) => r.trim())
    .join(' ')
  if (!foot.includes(FOOTER)) return null
  const head = rows.findLastIndex((r) => r.trim() === 'Select model')
  if (head < 0) return null
  const found = rows
    .slice(head + 1)
    .map((r) => ROW.exec(r))
    .filter((m) => m !== null)
  return { labels: found.map((m) => m[2]), cursor: found.findIndex((m) => m[1]) }
}

/** The row for a model alias: the first of its family, so the newest one. */
export function menuRowFor(menu: ModelMenu, alias: string): number {
  return menu.labels.findIndex((l) => l.toLowerCase().split(/\s/)[0] === alias)
}

export interface MenuKeys {
  screen: () => string[]
  open: () => void
  press: (keys: string) => void
  sleep: (ms: number) => Promise<void>
}

/** Pick `alias` in the `/model` menu for this session only; false when it could not. */
export async function pickInModelMenu(alias: string, io: MenuKeys): Promise<boolean> {
  const until = async (ok: (m: ModelMenu) => boolean, ms: number): Promise<ModelMenu | null> => {
    for (let waited = 0; waited <= ms; waited += POLL_MS) {
      const menu = readModelMenu(io.screen())
      if (menu && ok(menu)) return menu
      await io.sleep(POLL_MS)
    }
    return null
  }
  io.open()
  let menu = await until((m) => m.cursor >= 0 && menuRowFor(m, alias) >= 0, OPEN_MS)
  for (let step = 0; menu && step < MAX_STEPS; step++) {
    const { cursor } = menu
    const row = menuRowFor(menu, alias)
    if (row === cursor) {
      io.press('s')
      return true
    }
    io.press(row < cursor ? UP : DOWN)
    menu = await until((m) => m.cursor >= 0 && m.cursor !== cursor, STEP_MS)
  }
  return false
}

const switching = new Set<TabId>()

/** Switch the tab's running session to a model, leaving the default for new sessions alone. */
export async function switchSessionModel(tabId: TabId, alias: string): Promise<void> {
  if (switching.has(tabId)) return
  // another dialog has the keys: typing now would answer it
  if (uiKeysOwner(tabId) === 'tui') return focusTerm(tabId)
  switching.add(tabId)
  try {
    const picked = await pickInModelMenu(alias, {
      screen: () => visibleScreen(tabId),
      open: () => window.claudeTerm.submitPrompt(tabId, '/model', 0),
      press: (keys) => window.claudeTerm.ptyInput(tabId, keys),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    })
    // whatever is on screen is the user's to finish
    if (!picked) focusTerm(tabId)
  } finally {
    switching.delete(tabId)
  }
}
