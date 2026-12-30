import { describe, expect, it, vi } from 'vitest'

vi.mock('./term-registry', () => ({ focusTerm: vi.fn(), visibleScreen: vi.fn() }))

import { EFFORT_MENU, MODEL_MENU, pickInMenu, type MenuKind } from './session-menu'

const LABELS = [
  '1.  Default (recommended)  Opus 5.6 · For complex work and everyday tasks',
  '2.  Opus 5.6               For complex work and everyday tasks',
  '3.  Fable 5.2              For your toughest challenges',
  '4.  Sonnet 5.6             Most efficient for simpler tasks',
  '5.  Haiku 5.5 ✔            Fastest for quick answers',
  '6.  Opus 5.5               For complex work and everyday tasks',
  '▸   More models'
]
const PROMPT = ['────', '❯ ', '────', '  ⏵⏵ auto mode on (shift+tab to cycle)']

const modelScreen = (cursor: number, labels = LABELS): string[] => [
  '❯ 1. something said earlier',
  '▔▔▔▔▔▔▔▔',
  '  Select model',
  '  Your pick is the default for new sessions. For other models, use --model.',
  '',
  ...labels.map((l, i) => `  ${i === cursor ? '❯' : ' '} ${l}`),
  '',
  '  ◐ Medium effort (default) ←/→ to adjust',
  '',
  '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel'
]

const MARKS = [1, 10, 20, 30, 40]
/** `max` can't be saved: there Enter is the session-only key. */
const effortScreen = (cursor: number, atMax = cursor === 4): string[] => [
  '▔▔▔▔▔▔▔▔',
  '  Effort',
  '',
  '      Faster                             Smarter',
  `      ${'─'.repeat(MARKS[cursor])}▲${'─'.repeat(41 - MARKS[cursor])}      Ultracode  off`,
  '      low     medium     high     xhigh      max      tab to toggle',
  ...(atMax ? ['      May use excessive tokens resulting in long response times.'] : []),
  '',
  atMax
    ? '  ←/→ to adjust · enter to use this session only · esc to cancel'
    : '  ←/→ to adjust · s to use this session only · enter to save · esc to cancel'
]

/** A session whose menu opens after a few looks and follows the arrows. */
function session(
  kind: MenuKind,
  cursor: number,
  { draw = (at: number) => modelScreen(at), opens = true, moves = true } = {}
): { keys: string[]; run: (option: string) => Promise<boolean> } {
  const keys: string[] = []
  let looks = -1
  return {
    keys,
    run: (option) =>
      pickInMenu(kind, option, {
        open: () => (looks = 0),
        screen: () => (opens && looks >= 0 && looks++ > 3 ? draw(cursor) : PROMPT),
        press: (k) => {
          keys.push(k)
          if (moves && k === kind.back) cursor--
          if (moves && k === kind.forward) cursor++
        },
        sleep: async () => {}
      })
  }
}

describe('the model menu', () => {
  it('reads the rows, the cursor and the session-only key', () => {
    expect(MODEL_MENU.read(modelScreen(4))).toEqual({
      options: ['default', 'opus', 'fable', 'sonnet', 'haiku', 'opus', 'more'],
      cursor: 4,
      take: 's'
    })
  })

  it('reads a footer wrapped by a narrow terminal', () => {
    const rows = modelScreen(0)
    rows.splice(-1, 1, '  ↑/↓ to navigate · s to use this', '  session only · enter to save')
    expect(MODEL_MENU.read(rows)?.cursor).toBe(0)
  })

  it('ignores a menu quoted in the conversation', () => {
    expect(MODEL_MENU.read([...modelScreen(0), ...PROMPT])).toBeNull()
  })

  it('ignores a menu without a session-only key', () => {
    const rows = modelScreen(0)
    rows[rows.length - 1] = '  ↑/↓ to navigate · enter to save · esc to cancel'
    expect(MODEL_MENU.read(rows)).toBeNull()
  })
})

describe('the effort menu', () => {
  it('reads the stop under the marker', () => {
    for (let at = 0; at < 5; at++) expect(EFFORT_MENU.read(effortScreen(at))?.cursor).toBe(at)
    expect(EFFORT_MENU.read(effortScreen(0))?.options).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
  })

  it('takes max with Enter, the others with s', () => {
    expect(EFFORT_MENU.read(effortScreen(4))?.take).toBe('\r')
    expect(EFFORT_MENU.read(effortScreen(3))?.take).toBe('s')
  })
})

describe('pickInMenu', () => {
  it('moves up to the row and takes it for this session', async () => {
    const s = session(MODEL_MENU, 4)
    expect(await s.run('fable')).toBe(true)
    expect(s.keys).toEqual(['\x1b[A', '\x1b[A', 's'])
  })

  it('moves down, and only takes it when already there', async () => {
    const down = session(MODEL_MENU, 0)
    await down.run('opus')
    expect(down.keys).toEqual(['\x1b[B', 's'])
    const there = session(MODEL_MENU, 4)
    await there.run('haiku')
    expect(there.keys).toEqual(['s'])
  })

  it('moves the effort slider both ways', async () => {
    const up = session(EFFORT_MENU, 2, { draw: (at) => effortScreen(at) })
    await up.run('max')
    expect(up.keys).toEqual(['\x1b[C', '\x1b[C', '\r'])
    const down = session(EFFORT_MENU, 4, { draw: (at) => effortScreen(at) })
    await down.run('high')
    expect(down.keys).toEqual(['\x1b[D', '\x1b[D', 's'])
  })

  it('never presses the key of the option it just left', async () => {
    const looks = [0, 0, 0, 0, 0]
    // the first look after a move still has the old footer
    const draw = (at: number): string[] => effortScreen(at, at === 4 || looks[at]++ === 0)
    const s = session(EFFORT_MENU, 4, { draw })
    await s.run('xhigh')
    expect(s.keys).toEqual(['\x1b[D', 's'])
  })

  it('presses nothing when the menu never opens or lacks the option', async () => {
    const closed = session(MODEL_MENU, 0, { opens: false })
    expect(await closed.run('opus')).toBe(false)
    const lacking = session(MODEL_MENU, 0, { draw: (at) => modelScreen(at, LABELS.slice(0, 2)) })
    expect(await lacking.run('haiku')).toBe(false)
    expect([...closed.keys, ...lacking.keys]).toEqual([])
  })

  it('gives up without picking when the cursor does not move', async () => {
    const s = session(MODEL_MENU, 4, { moves: false })
    expect(await s.run('opus')).toBe(false)
    expect(s.keys).toEqual(['\x1b[A'])
  })
})
