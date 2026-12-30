import { tmpdir } from 'os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))

import { buildSettingsOverlay } from './settings-overlay'

const permissions = (...rest: [Parameters<typeof buildSettingsOverlay>[3]?, string[]?]): unknown =>
  JSON.parse(buildSettingsOverlay(1, 't', 'x', ...rest)).permissions

describe('buildSettingsOverlay', () => {
  it('hands the session its extra folders, and guards the originals of its copies', () => {
    const set = { dir: '/s', main: '/s/app', copies: [{ path: '/s/lib', original: '/lib' }] }
    expect(permissions(set, ['/s/lib', '/app/research'])).toEqual({
      additionalDirectories: ['/s/lib', '/app/research'],
      ask: ['Edit(//lib/**)']
    })
    expect(permissions(null, ['/lib'])).toEqual({ additionalDirectories: ['/lib'] })
    expect(permissions()).toBeUndefined()
  })
})
