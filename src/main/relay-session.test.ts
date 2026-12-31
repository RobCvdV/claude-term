import { tmpdir } from 'os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { atlassianPlugins, modelSpoke, relayArgs } from './relay-session'

describe('relay session', () => {
  it('finds the enabled Atlassian plugin only', () => {
    const settings = JSON.stringify({
      enabledPlugins: { 'atlassian-mcp@a': true, 'atlassian@b': false, 'github@a': true }
    })
    expect(atlassianPlugins(settings)).toEqual(['atlassian-mcp@a'])
    expect(atlassianPlugins('')).toEqual([])
  })

  it('starts without tools, or the settings and hooks of the user', () => {
    const args = relayArgs('/mod', ['atlassian-mcp@a'])
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({
      enabledPlugins: { 'atlassian-mcp@a': true }
    })
  })

  it('notices the model answering', () => {
    expect(modelSpoke('{"type":"assistant","message":{}}')).toBe(true)
    expect(modelSpoke('{"type":"system"}')).toBe(false)
    expect(modelSpoke('noise')).toBe(false)
  })
})
