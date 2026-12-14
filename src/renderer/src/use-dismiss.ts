import { useEffect, useRef } from 'react'

/** Status-bar dropdowns open on purpose (right-click, or a click on a chip
 *  whose only job is the list), never on hover; this closes one on a click
 *  outside `anchor` or Escape. */
export function useDismiss(
  open: boolean,
  anchor: React.RefObject<HTMLElement | null>,
  close: () => void
): void {
  const closeRef = useRef(close)
  useEffect(() => {
    closeRef.current = close
  })
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!anchor.current?.contains(e.target as Node)) closeRef.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeRef.current()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, anchor])
}
