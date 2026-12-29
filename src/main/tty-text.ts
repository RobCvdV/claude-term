/**
 * Terminal output as plain text without any whitespace, to look for a phrase:
 * a TUI wraps lines at the tab width and moves the cursor instead of printing
 * spaces. Pass a whole tail, not one chunk: a read can split an escape sequence.
 */
export function flatText(raw: string): string {
  return (
    raw
      // eslint-disable-next-line no-control-regex -- stripping escapes needs ESC
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex -- as above
      .replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]/g, '')
      // eslint-disable-next-line no-control-regex -- as above
      .replace(/\x1b./g, '')
      .replace(/\s+/g, '')
  )
}
