// Which app action a keypress in the terminal window means, per platform.
//
// macOS: ⌘ is free for the app, so ⌘T, ⌘W, ⌘K, … as everywhere on a Mac.
// Windows/Linux: Ctrl is the shell's and Claude Code's (Ctrl+W deletes a word,
// Ctrl+K kills the line, Ctrl+[ is Esc, Ctrl+O opens the transcript, …), so the
// app follows Windows Terminal / VS Code instead: Ctrl+Shift+<letter>,
// Ctrl+Tab to switch tabs, Ctrl+1…9 to jump to one, Ctrl+F4 to close, F1 help.

export const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')

export type AppKey =
  | { kind: 'newTab' }
  | { kind: 'openFolder' }
  | { kind: 'closeTab' }
  | { kind: 'palette' }
  | { kind: 'focusBox' }
  | { kind: 'search' }
  | { kind: 'attention' }
  | { kind: 'help' }
  | { kind: 'step'; delta: 1 | -1 }
  | { kind: 'tab'; index: number }

export interface KeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export function appKeyFor(e: KeyLike, mac: boolean = IS_MAC): AppKey | null {
  return mac ? macAppKey(e) : pcAppKey(e)
}

function macAppKey(e: KeyLike): AppKey | null {
  if (!e.metaKey) return null
  if (e.key === 't') return { kind: 'newTab' }
  if (e.key === 'o') return { kind: 'openFolder' }
  if (e.key === 'w') return { kind: 'closeTab' }
  if (e.key === 'k') return { kind: 'palette' }
  if (e.key === 'l') return { kind: 'focusBox' }
  if (e.key === 'f') return { kind: 'search' }
  if (e.key.toLowerCase() === 'a' && e.shiftKey) return { kind: 'attention' }
  if (e.key === '[') return { kind: 'step', delta: -1 }
  if (e.key === ']') return { kind: 'step', delta: 1 }
  if (e.key >= '1' && e.key <= '9') return { kind: 'tab', index: Number(e.key) - 1 }
  return null
}

const PC_SHIFT_LETTERS: Record<string, AppKey> = {
  KeyT: { kind: 'newTab' },
  KeyO: { kind: 'openFolder' },
  KeyW: { kind: 'closeTab' },
  KeyP: { kind: 'palette' },
  KeyL: { kind: 'focusBox' },
  KeyF: { kind: 'search' },
  KeyA: { kind: 'attention' }
}

function pcAppKey(e: KeyLike): AppKey | null {
  if (e.metaKey || e.altKey) return null
  if (!e.ctrlKey) return e.code === 'F1' && !e.shiftKey ? { kind: 'help' } : null
  if (e.code === 'Tab') return { kind: 'step', delta: e.shiftKey ? -1 : 1 }
  if (e.code === 'PageDown' && !e.shiftKey) return { kind: 'step', delta: 1 }
  if (e.code === 'PageUp' && !e.shiftKey) return { kind: 'step', delta: -1 }
  if (e.code === 'F4' && !e.shiftKey) return { kind: 'closeTab' }
  if (e.shiftKey) return PC_SHIFT_LETTERS[e.code] ?? null
  const digit = /^Digit([1-9])$/.exec(e.code)
  return digit ? { kind: 'tab', index: Number(digit[1]) - 1 } : null
}

/**
 * Keys a Windows/Linux terminal must let pass rather than send to the shell:
 * the app's own, and the menu's accelerators (there the page sees a key before
 * the menu does, and xterm would swallow it).
 */
export function passesTerminal(e: KeyLike): boolean {
  if (appKeyFor(e, false)) return true
  if (!e.ctrlKey || e.metaKey || e.altKey) return false
  if (e.shiftKey) return ['KeyN', 'KeyM', 'KeyE', 'KeyB'].includes(e.code)
  return ['Comma', 'Slash', 'Digit0', 'Equal', 'Minus'].includes(e.code)
}

/** Terminal copy/paste on Windows/Linux: Ctrl+Shift+C/V, and Ctrl+C/V as in
 *  Windows Terminal (Ctrl+C copies only while text is selected). */
export function terminalClipKey(e: KeyLike, hasSelection: boolean): 'copy' | 'paste' | null {
  if (!e.ctrlKey || e.metaKey || e.altKey) return null
  if (e.code === 'KeyV') return 'paste'
  if (e.code === 'KeyC' && (e.shiftKey || hasSelection)) return 'copy'
  return null
}

/**
 * A shortcut as the user reads it. Labels are written the Mac way (`⌘T`);
 * elsewhere they come out as that platform's key. `where`: the terminal window
 * (the Ctrl+Shift scheme above) or a window without a terminal (plain Ctrl).
 */
export function keyLabel(mac: string, where: 'term' | 'plain' = 'term', isMac = IS_MAC): string {
  if (isMac) return mac
  if (where === 'term' && PC_TERM_LABELS[mac] !== undefined) return PC_TERM_LABELS[mac]
  return mac
    .split(' ')
    .map((part) => pcLabel(part))
    .join(' ')
}

/** Terminal-window keys that aren't a plain ⌘→Ctrl swap on Windows/Linux. */
const PC_TERM_LABELS: Record<string, string> = {
  '⌘T': 'Ctrl+Shift+T',
  '⌘O': 'Ctrl+Shift+O',
  '⌘W': 'Ctrl+Shift+W',
  '⌘K': 'Ctrl+Shift+P',
  '⌘L': 'Ctrl+Shift+L',
  '⌘F': 'Ctrl+Shift+F',
  '⌘⇧A': 'Ctrl+Shift+A',
  '⇧⌘A': 'Ctrl+Shift+A',
  '⌘[ ⌘]': 'Ctrl+Tab',
  '⌘1 …9': 'Ctrl+1 …9',
  '⌘1–9': 'Ctrl+1–9',
  '⌘N': 'Ctrl+Shift+N',
  '⇧⌘N': '', // menu and palette only there
  '⌘E': 'Ctrl+Shift+E',
  '⇧⌘E': 'Ctrl+Shift+B',
  '⌘C ⌘V': 'Ctrl+C Ctrl+V',
  '⌘/': 'F1',
  '⌥Tab': 'F6'
}

function pcLabel(part: string): string {
  const mods: string[] = []
  let rest = part
  while (rest && '⌃⌥⇧⌘'.includes(rest[0])) {
    mods.push({ '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift', '⌘': 'Ctrl' }[rest[0]] as string)
    rest = rest.slice(1)
  }
  if (mods.length === 0) return part
  const order = ['Ctrl', 'Alt', 'Shift'].filter((m) => mods.includes(m))
  return [...order, rest === '⌫' ? 'Backspace' : rest === '↵' ? 'Enter' : rest].join('+')
}

let appKeyHandler: ((k: AppKey) => boolean) | null = null

/** App runs the actions; set while the window's key handler is live. */
export function setAppKeyHandler(fn: ((k: AppKey) => boolean) | null): void {
  appKeyHandler = fn
}

/** Run an app key from a place that keeps the event from reaching the window
 *  (the prompt box: Monaco would take Ctrl+Shift+P and friends for itself). */
export function runAppKey(k: AppKey): boolean {
  return appKeyHandler?.(k) ?? false
}

/** ⌘ on a Mac, Ctrl elsewhere — for windows without a terminal (the file
 *  window), where Ctrl is free for the app as in any Windows editor. */
export function cmdKey(e: KeyLike, mac: boolean = IS_MAC): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}
