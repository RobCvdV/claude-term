import { describe, expect, it } from 'vitest'
import { blankRecord, SessionIndex } from './session-index'

describe('a session moved to the background', () => {
  it('stays its tab’s own after a /clear, whatever was recorded first', () => {
    const index = new SessionIndex(null)
    index.carryOver('old', 'moved', 1)
    index.put({ ...blankRecord('cleared', 2), name: 'Planning race' })
    index.keepMoved('moved', 'cleared', 3)
    expect(index.get('cleared')).toMatchObject({ name: 'Planning race', moved: true })
    index.keepMoved('cleared', 'again', 4)
    expect(index.get('again')?.moved).toBe(true)
  })

  it('remembers what it had running until nothing is left', () => {
    const index = new SessionIndex(null)
    index.carryOver('old', 'moved', 1)
    const work = [{ kind: 'shell', label: 'npm run build', since: null }]
    index.saveRunning('moved', { work, wakeup: null }, 2)
    expect(index.get('moved')).toMatchObject({ moved: true, running: { work } })
    index.saveRunning('moved', { work: [], wakeup: null }, 3)
    expect(index.get('moved')?.running).toBeUndefined()
  })

  it('is not made of any other session', () => {
    const index = new SessionIndex(null)
    index.put(blankRecord('own', 1))
    index.keepMoved('own', 'cleared', 2)
    expect(index.get('cleared')).toBeNull()
  })
})
