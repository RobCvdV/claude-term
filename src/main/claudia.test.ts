import { describe, expect, it } from 'vitest'
import { claudiaSource } from './claudia'

const home = '/Users/me'
const checkout = '/Users/me/Dev/ai-face/scripts/summon.sh'

describe('claudiaSource', () => {
  it('starts her installed app', () => {
    expect(claudiaSource({ env: {}, home, installed: true, exists: () => true })).toEqual({
      kind: 'app'
    })
  })

  it('runs her checkout when CLAUDIA_DIR names one, even with the app installed', () => {
    const env = { CLAUDIA_DIR: '/src/ai-face' }
    expect(claudiaSource({ env, home, installed: true, exists: () => true })).toEqual({
      kind: 'source',
      script: '/src/ai-face/scripts/summon.sh'
    })
    expect(claudiaSource({ env, home, installed: true, exists: () => false })).toBeNull()
  })

  it('falls back to a checkout in ~/Dev/ai-face, else there is none', () => {
    const exists = (p: string): boolean => p === checkout
    expect(claudiaSource({ env: {}, home, installed: false, exists })).toEqual({
      kind: 'source',
      script: checkout
    })
    expect(claudiaSource({ env: {}, home, installed: false, exists: () => false })).toBeNull()
  })
})
