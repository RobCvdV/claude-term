import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OpenPrs } from './open-prs'

describe('OpenPrs', () => {
  let dir: string
  const file = (): string => join(dir, 'open-prs.json')
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'open-prs-'))))
  afterEach(() => rmSync(dir, { recursive: true }))

  it('keeps the open PRs over a restart, without the merged ones', () => {
    const before = new OpenPrs(file)
    before.set('a#x', 1)
    before.set('a#y', 2)
    before.delete('a#y')
    const after = new OpenPrs(file)
    expect(after.get('a#x')).toBe(1)
    expect(after.get('a#y')).toBeUndefined()
  })

  it('drops very old ones and survives a broken file', () => {
    new OpenPrs(file, () => 0).set('a#x', 1)
    expect(new OpenPrs(file).get('a#x')).toBeUndefined()
    writeFileSync(file(), '{')
    expect(new OpenPrs(file).get('a#x')).toBeUndefined()
  })
})
