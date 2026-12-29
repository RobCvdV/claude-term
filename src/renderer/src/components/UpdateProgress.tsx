import { useEffect, useRef, useState } from 'react'

/** Covers the window while sessions move before an update's restart: a key
 *  typed into a terminal then would end up in the move. */
export function UpdateProgress({ onDone }: { onDone: () => void }): React.JSX.Element | null {
  const [text, setText] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })

  useEffect(() => window.claudeTerm.onUpdateProgress(setText), [])

  const shown = text !== null
  useEffect(() => {
    if (!shown) return
    box.current?.focus()
    const block = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', block, true)
    return () => {
      window.removeEventListener('keydown', block, true)
      done.current()
    }
  }, [shown])

  if (!shown) return null
  return (
    <div className="update-progress" ref={box} tabIndex={-1} role="status">
      <div>
        <strong>{text}</strong>
        <span>They keep working in the background and reopen in their tabs.</span>
      </div>
    </div>
  )
}
