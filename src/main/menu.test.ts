import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, Menu: {} }))
vi.mock('./app-settings', () => ({
  appSettings: () => ({}),
  onAppSettings: () => () => {},
  setAppSettings: () => {}
}))

const { panelForKey } = await import('./menu')

const key = (
  over: Partial<Parameters<typeof panelForKey>[0]> = {}
): Parameters<typeof panelForKey>[0] => ({
  type: 'keyDown',
  code: 'KeyE',
  meta: true,
  shift: false,
  control: false,
  alt: false,
  ...over
})

describe('panelForKey', () => {
  it('⌘E is Mission control, ⇧⌘E the Work board', () => {
    expect(panelForKey(key(), true)).toBe('mission')
    expect(panelForKey(key({ shift: true }), true)).toBe('board')
  })

  it('on Windows/Linux: Ctrl+Shift+E Mission control, Ctrl+Shift+B the board', () => {
    const pc = { meta: false, control: true, shift: true }
    expect(panelForKey(key(pc), false)).toBe('mission')
    expect(panelForKey(key({ ...pc, code: 'KeyB' }), false)).toBe('board')
    // plain Ctrl+E stays the shell's (end of line)
    expect(panelForKey(key({ ...pc, shift: false }), false)).toBeNull()
  })

  it('ignores key-ups, other modifiers and other keys', () => {
    expect(panelForKey(key({ type: 'keyUp' }), true)).toBeNull()
    expect(panelForKey(key({ meta: false }), true)).toBeNull()
    expect(panelForKey(key({ alt: true }), true)).toBeNull()
    expect(panelForKey(key({ control: true }), true)).toBeNull()
    expect(panelForKey(key({ code: 'KeyP' }), true)).toBeNull()
  })
})
