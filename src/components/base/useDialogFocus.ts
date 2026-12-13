import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const stack: HTMLElement[] = []
const focusable = 'button, input, textarea, select, a[href], summary, [tabindex], [contenteditable]'

/** Focus stays in the top dialog. Portaled controls handle their own keys first. */
export function useDialogFocus(
  ref: RefObject<HTMLElement>,
  open: boolean,
  onClose: () => void
) {
  const close = useRef(onClose)
  close.current = onClose
  // React focuses autoFocus fields during commit, before layout effects.
  const [initialFocus] = useState(() => (open ? document.activeElement : null))
  useLayoutEffect(() => {
    const dialog: HTMLElement | null = ref.current
    if (!open || !dialog) {
      return
    }
    const previous = initialFocus ?? document.activeElement
    stack.push(dialog)
    const controls = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(focusable)).filter(
        (node) => node.tabIndex >= 0 && !node.matches(':disabled') &&
          !node.closest('[inert]') && node.getClientRects().length &&
          getComputedStyle(node).visibility !== 'hidden'
      )
    if (!dialog.contains(document.activeElement)) {
      dialog.focus({ preventScroll: true })
    }
    const handle = (event: KeyboardEvent) => {
      if (stack.at(-1) !== dialog || event.defaultPrevented || event.isComposing ||
          event.keyCode === 229 || document.querySelector('dialog[open]')) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!event.repeat) {
          close.current()
        }
      } else if (event.key === 'Tab') {
        const nodes = controls()
        const index = nodes.findIndex((node) => node === document.activeElement)
        if (index < 0 || (event.shiftKey ? index === 0 : index === nodes.length - 1)) {
          event.preventDefault()
          const next = event.shiftKey ? nodes.at(-1) : nodes[0]
          const target = next ?? dialog
          target.focus()
        }
      }
    }
    document.addEventListener('keydown', handle)
    return () => {
      document.removeEventListener('keydown', handle)
      const top = stack.at(-1) === dialog
      stack.splice(stack.indexOf(dialog), 1)
      if (top && previous instanceof HTMLElement && previous.isConnected &&
          (dialog.contains(document.activeElement) || document.activeElement === document.body)) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [ref, open, initialFocus])
}
