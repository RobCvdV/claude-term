import { describe, expect, it } from 'vitest'
import {
  colorDistance,
  freeWorkNumber,
  lightness,
  PROJECT_COLORS,
  projectColor,
  randomWorkColor
} from './project-colors'

const palette = [...new Set(Object.values(PROJECT_COLORS))]

describe('projectColor', () => {
  it('knows the built-in projects, and nothing else', () => {
    expect(projectColor('mendrix-tms', {})).toBe(PROJECT_COLORS['mendrix-tms'])
    expect(projectColor('synthor', {})).toBeUndefined()
    expect(projectColor('constructor', {})).toBeUndefined()
  })

  it('lets the settings change, add and switch off', () => {
    const overrides = { 'mendrix-tms': 'teal', synthor: '#006633', qedit: 'off' }
    expect(projectColor('mendrix-tms', overrides)).toBe('teal')
    expect(projectColor('synthor', overrides)).toBe('#006633')
    expect(projectColor('qedit', overrides)).toBeNull()
  })
})

describe('the built-in colours', () => {
  it('can be told apart', () => {
    for (const a of palette)
      for (const b of palette) if (a !== b) expect(colorDistance(a, b)).toBeGreaterThan(0.15)
  })
})

describe('freeWorkNumber', () => {
  it('takes the lowest free one', () => {
    expect(freeWorkNumber([])).toBe(1)
    expect(freeWorkNumber([1, 3])).toBe(2)
    expect(freeWorkNumber([2, 1])).toBe(3)
  })
})

describe('randomWorkColor', () => {
  // a fixed sequence, so a run can't fail by chance
  const seeded = (seed: number) => (): number => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }

  it('shows on the dark tab bar and keeps away from the taken colours', () => {
    const random = seeded(7)
    const taken = [...palette]
    for (let i = 0; i < 5; i++) {
      const color = randomWorkColor(taken, random)
      expect(color).toMatch(/^#[0-9a-f]{6}$/)
      expect(lightness(color)).toBeGreaterThan(0.57)
      for (const t of taken) expect(colorDistance(color, t)).toBeGreaterThan(0.1)
      taken.push(color)
    }
  })

  it('differs from one time to the next', () => {
    expect(randomWorkColor(palette, seeded(1))).not.toBe(randomWorkColor(palette, seeded(2)))
  })

  it('ignores colour names it cannot measure', () => {
    expect(randomWorkColor(['red'], seeded(3))).toMatch(/^#[0-9a-f]{6}$/)
  })
})
