import { describe, expect, it } from 'vitest'
import {
  appKeyFor,
  cmdKey,
  keyLabel,
  passesTerminal,
  terminalClipKey,
  type KeyLike
} from './app-keys'

const k = (code: string, mods: Partial<KeyLike> = {}, key = ''): KeyLike => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods
})
const ctrl = { ctrlKey: true }
const ctrlShift = { ctrlKey: true, shiftKey: true }

describe('appKeyFor on a Mac', () => {
  it('keeps the ⌘ keys', () => {
    expect(appKeyFor(k('KeyT', { metaKey: true }, 't'), true)).toEqual({ kind: 'newTab' })
    expect(appKeyFor(k('KeyK', { metaKey: true }, 'k'), true)).toEqual({ kind: 'palette' })
    expect(appKeyFor(k('BracketRight', { metaKey: true }, ']'), true)).toEqual({
      kind: 'step',
      delta: 1
    })
    expect(appKeyFor(k('Digit3', { metaKey: true }, '3'), true)).toEqual({ kind: 'tab', index: 2 })
    expect(appKeyFor(k('KeyT', ctrl, 't'), true)).toBeNull()
  })
})

describe('appKeyFor on Windows', () => {
  it('uses the Windows Terminal / VS Code keys', () => {
    expect(appKeyFor(k('KeyT', ctrlShift), false)).toEqual({ kind: 'newTab' })
    expect(appKeyFor(k('KeyW', ctrlShift), false)).toEqual({ kind: 'closeTab' })
    expect(appKeyFor(k('F4', ctrl), false)).toEqual({ kind: 'closeTab' })
    expect(appKeyFor(k('KeyP', ctrlShift), false)).toEqual({ kind: 'palette' })
    expect(appKeyFor(k('Tab', ctrl), false)).toEqual({ kind: 'step', delta: 1 })
    expect(appKeyFor(k('Tab', ctrlShift), false)).toEqual({ kind: 'step', delta: -1 })
    expect(appKeyFor(k('PageUp', ctrl), false)).toEqual({ kind: 'step', delta: -1 })
    expect(appKeyFor(k('Digit1', ctrl), false)).toEqual({ kind: 'tab', index: 0 })
    expect(appKeyFor(k('F1'), false)).toEqual({ kind: 'help' })
  })

  it('leaves plain Ctrl+letters to the shell and Claude Code', () => {
    for (const code of ['KeyT', 'KeyW', 'KeyK', 'KeyL', 'KeyO', 'KeyF', 'KeyC', 'BracketLeft']) {
      expect(appKeyFor(k(code, ctrl), false)).toBeNull()
      expect(passesTerminal(k(code, ctrl))).toBe(false)
    }
  })

  it('lets the menu keys through the terminal', () => {
    expect(passesTerminal(k('KeyN', ctrlShift))).toBe(true)
    expect(passesTerminal(k('KeyB', ctrlShift))).toBe(true)
    expect(passesTerminal(k('Comma', ctrl))).toBe(true)
  })
})

describe('terminalClipKey', () => {
  it('copies on Ctrl+C only with a selection, always on Ctrl+Shift+C', () => {
    expect(terminalClipKey(k('KeyC', ctrl), true)).toBe('copy')
    expect(terminalClipKey(k('KeyC', ctrl), false)).toBeNull()
    expect(terminalClipKey(k('KeyC', ctrlShift), false)).toBe('copy')
    expect(terminalClipKey(k('KeyV', ctrl), false)).toBe('paste')
    expect(terminalClipKey(k('KeyV', ctrlShift), false)).toBe('paste')
  })
})

describe('cmdKey', () => {
  it('is ⌘ on a Mac, Ctrl elsewhere', () => {
    expect(cmdKey(k('KeyO', { metaKey: true }), true)).toBe(true)
    expect(cmdKey(k('KeyO', ctrl), true)).toBe(false)
    expect(cmdKey(k('KeyO', ctrl), false)).toBe(true)
  })
})

describe('keyLabel', () => {
  it('leaves Mac labels as they are on a Mac', () => {
    expect(keyLabel('⌘T', 'term', true)).toBe('⌘T')
  })

  it('writes the terminal window keys the Windows way', () => {
    expect(keyLabel('⌘T', 'term', false)).toBe('Ctrl+Shift+T')
    expect(keyLabel('⌘K', 'term', false)).toBe('Ctrl+Shift+P')
    expect(keyLabel('⌘[ ⌘]', 'term', false)).toBe('Ctrl+Tab')
    expect(keyLabel('⇧⌘E', 'term', false)).toBe('Ctrl+Shift+B')
    expect(keyLabel('⇧⌘M', 'term', false)).toBe('Ctrl+Shift+M')
    expect(keyLabel('⇧⌘N', 'term', false)).toBe('')
    expect(keyLabel('⌃`', 'term', false)).toBe('Ctrl+`')
  })

  it('writes the file window keys as plain Ctrl', () => {
    expect(keyLabel('⌘P', 'plain', false)).toBe('Ctrl+P')
    expect(keyLabel('⇧⌘P', 'plain', false)).toBe('Ctrl+Shift+P')
    expect(keyLabel('⌥⌘L', 'plain', false)).toBe('Ctrl+Alt+L')
    expect(keyLabel('⌘↵', 'plain', false)).toBe('Ctrl+Enter')
  })
})
