import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('child_process', () => ({
  execFile: vi.fn((_file, _args, _opts, cb: (err: null, stdout: string) => void) =>
    cb(null, 'PATH=/opt/homebrew/bin:/usr/bin\nHOME=/Users/x\n')
  )
}))

import { loginShellEnv, withLoginPath } from './shell-env'

describe('withLoginPath', () => {
  it('puts the login PATH first, keeps the rest, and drops repeats', () => {
    expect(withLoginPath('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin')).toBe(
      '/opt/homebrew/bin:/usr/bin:/bin:/usr/local/bin'
    )
  })

  it('still reaches the Homebrew tools when the login shell gave nothing', () => {
    expect(withLoginPath(undefined, '/usr/bin:/bin:/usr/sbin:/sbin')).toBe(
      '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin'
    )
  })
})

describe('loginShellEnv', () => {
  const path = process.env.PATH
  afterEach(() => {
    process.env.PATH = path
  })

  it('gives the app itself the login PATH, so git finds git-lfs', async () => {
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    const env = await loginShellEnv()
    const want = '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin'
    expect(env.PATH).toBe(want)
    expect(process.env.PATH).toBe(want)
  })
})
