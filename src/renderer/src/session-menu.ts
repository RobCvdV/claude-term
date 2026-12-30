import type { TabId } from '../../shared/types'
import { EFFORT_CHOICES } from './model-choices'
import { focusTerm, visibleScreen } from './term-registry'
import { uiKeysOwner } from './ui-keys'

// `/model <name>` and `/effort <level>` also change the default for every new
// session. Only their menus can switch one session, so those are driven.

const FOOTER = /(\S+) to use this session only/
const KEYS: Record<string, string> = { s: 's', enter: '\r' }
const MODEL_ROW = /^\s*(❯\s*)?(?:\d+\.|[▸▾])\s+(\S.*)$/

const POLL_MS = 40
const OPEN_MS = 5000
const STEP_MS = 1000
const MAX_STEPS = 30

export interface SessionMenu {
  /** what each row or slider stop is picked by, in order */
  options: string[]
  /** index of the option the cursor is on, -1 when none is */
  cursor: number
  /** the key that takes it for this session only; it differs per option */
  take: string
}

export interface MenuKind {
  command: string
  read: (screen: string[]) => SessionMenu | null
  back: string
  forward: string
}

/** The open menu's rows under `title`, and its session-only key. */
function openMenu(screen: string[], title: string): { rows: string[]; take: string } | null {
  const rows = screen.filter((r) => r.trim())
  // only at the very bottom: the same text higher up is part of the conversation
  const foot = rows
    .slice(-4)
    .map((r) => r.trim())
    .join(' ')
  const take = KEYS[FOOTER.exec(foot)?.[1] ?? '']
  const head = rows.findLastIndex((r) => r.trim() === title)
  return take && head >= 0 ? { rows: rows.slice(head + 1), take } : null
}

export const MODEL_MENU: MenuKind = {
  command: '/model',
  back: '\x1b[A',
  forward: '\x1b[B',
  read: (screen) => {
    const menu = openMenu(screen, 'Select model')
    if (!menu) return null
    const found = menu.rows.map((r) => MODEL_ROW.exec(r)).filter((m) => m !== null)
    return {
      // "Opus 5.6  For complex work" → opus; the newest of a family comes first
      options: found.map((m) => m[2].toLowerCase().split(/\s/)[0]),
      cursor: found.findIndex((m) => m[1]),
      take: menu.take
    }
  }
}

export const EFFORT_MENU: MenuKind = {
  command: '/effort',
  back: '\x1b[D',
  forward: '\x1b[C',
  read: (screen) => {
    const menu = openMenu(screen, 'Effort')
    const line = menu?.rows.findIndex((r) => r.includes('▲')) ?? -1
    if (!menu || line < 0) return null
    const marker = menu.rows[line].indexOf('▲')
    const stops = [...(menu.rows[line + 1] ?? '').matchAll(/\S+/g)].filter((m) =>
      EFFORT_CHOICES.some((c) => c.value === m[0])
    )
    return {
      options: stops.map((m) => m[0]),
      cursor: stops.findIndex((m) => marker >= m.index && marker < m.index + m[0].length),
      take: menu.take
    }
  }
}

export interface MenuIo {
  screen: () => string[]
  open: (command: string) => void
  press: (keys: string) => void
  sleep: (ms: number) => Promise<void>
}

/** Pick `option` in a menu for this session only; false when it could not. */
export async function pickInMenu(kind: MenuKind, option: string, io: MenuIo): Promise<boolean> {
  const until = async (
    ok: (m: SessionMenu) => boolean,
    ms: number
  ): Promise<SessionMenu | null> => {
    let last = ''
    for (let waited = 0; waited <= ms; waited += POLL_MS) {
      const menu = kind.read(io.screen())
      const seen = JSON.stringify(menu)
      // seen twice: a half-drawn menu can still show the previous option's key,
      // and Enter on the wrong one saves the default
      if (menu && seen === last && ok(menu)) return menu
      last = seen
      await io.sleep(POLL_MS)
    }
    return null
  }
  io.open(kind.command)
  let menu = await until((m) => m.cursor >= 0 && m.options.includes(option), OPEN_MS)
  for (let step = 0; menu && step < MAX_STEPS; step++) {
    const { cursor } = menu
    const target = menu.options.indexOf(option)
    if (target === cursor) {
      io.press(menu.take)
      return true
    }
    if (target < 0) return false
    io.press(target < cursor ? kind.back : kind.forward)
    menu = await until((m) => m.cursor >= 0 && m.cursor !== cursor, STEP_MS)
  }
  return false
}

const switching = new Set<TabId>()

/** Switch the tab's running session, leaving the default for new sessions alone. */
export async function switchSession(tabId: TabId, kind: MenuKind, option: string): Promise<void> {
  if (switching.has(tabId)) return
  // another dialog has the keys: typing now would answer it
  if (uiKeysOwner(tabId) === 'tui') return focusTerm(tabId)
  switching.add(tabId)
  try {
    const picked = await pickInMenu(kind, option, {
      screen: () => visibleScreen(tabId),
      open: (command) => window.claudeTerm.submitPrompt(tabId, command, 0),
      press: (keys) => window.claudeTerm.ptyInput(tabId, keys),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    })
    // whatever is on screen is the user's to finish
    if (!picked) focusTerm(tabId)
  } finally {
    switching.delete(tabId)
  }
}
