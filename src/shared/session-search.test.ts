import { describe, expect, it } from 'vitest'
import { searchSessions, sessionScore, type Findable } from './session-search'

const rec = (over: Partial<Findable>): Findable => ({
  sessionId: 's',
  name: null,
  aliases: [],
  ticket: null,
  branch: null,
  folders: [],
  lastActive: 0,
  ...over
})

const login = rec({
  sessionId: 'a',
  name: 'Login token storage',
  aliases: ['Flaky login test'],
  ticket: { key: 'MTX-12001', title: 'Token expires during sync' },
  branch: 'feature/MTX-12001-token-storage',
  folders: ['/Users/rob/Dev/mendrix-mobile-next'],
  lastActive: 100
})
const names = rec({
  sessionId: 'b',
  name: 'Session names',
  branch: 'feature/session-names',
  folders: ['/Users/rob/Dev/claude-term-names', '/Users/rob/Dev/claude-term-protocol'],
  lastActive: 200
})

describe('sessionScore', () => {
  it('finds a session by its name, an earlier name, the ticket key or title, and its folders', () => {
    for (const q of ['login', 'flaky', 'MTX-12001', '12001', 'expires sync', 'mobile-next'])
      expect(sessionScore(login, q)).toBeGreaterThan(0)
    expect(sessionScore(names, 'protocol')).toBeGreaterThan(0)
  })

  it('needs every word of the query', () => {
    expect(sessionScore(login, 'login protocol')).toBe(0)
  })

  it('ranks the name above a folder that merely contains the word', () => {
    const inName = rec({ name: 'Board times', folders: ['/x/app'] })
    const inFolder = rec({ name: 'Other work', folders: ['/x/board-times-checkout'] })
    expect(sessionScore(inName, 'board')).toBeGreaterThan(sessionScore(inFolder, 'board'))
  })
})

describe('searchSessions', () => {
  const live = (id: string): string | null => (id === 'b' ? 'tab-1' : null)

  it('gives the best match first, and says which tab an open one is in', () => {
    const found = searchSessions([names, login], 'login', live)
    expect(found.map((f) => f.sessionId)).toEqual(['a'])
    expect(found[0]).toMatchObject({ name: 'Login token storage', tabId: null })
    expect(searchSessions([login, names], 'names', live)[0].tabId).toBe('tab-1')
  })

  it('lists the most recent first for an empty query, up to the limit', () => {
    expect(searchSessions([login, names], ' ', live).map((f) => f.sessionId)).toEqual(['b', 'a'])
    expect(searchSessions([login, names], '', live, 1)).toHaveLength(1)
  })

  it('leaves out sessions with neither a name nor a folder, and names the rest by folder', () => {
    const bare = rec({ sessionId: 'c' })
    const unnamed = rec({ sessionId: 'd', folders: ['/x/ai-face'] })
    const found = searchSessions([bare, unnamed], '', live)
    expect(found.map((f) => [f.sessionId, f.name])).toEqual([['d', 'ai-face']])
  })
})
