import { describe, expect, it } from 'vitest'
import { withLoginPath } from './shell-env'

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
