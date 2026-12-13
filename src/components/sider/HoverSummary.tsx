import { createPortal } from 'react-dom'
import { create } from 'zustand'
import styles from './Sider.module.css'

type HoverData = {
  tag: string
  title: string
  description: string
  left: number
  top: number
}

const useHoverStore = create<{ item: HoverData | null }>(() => ({ item: null }))

export function showSiderHover(
  anchor: HTMLElement,
  tag: string,
  title: string,
  description: string
) {
  if (!description.trim()) {
    return
  }
  const rect = anchor.getBoundingClientRect()
  const left = rect.right + 10
  if (left + 318 > window.innerWidth) {
    return
  }
  const top = Math.min(window.innerHeight - 138, Math.max(44, rect.top - 4))
  useHoverStore.setState({
    item: { tag, title, description, left, top },
  })
}

export function hideSiderHover() {
  if (useHoverStore.getState().item !== null) {
    useHoverStore.setState({ item: null })
  }
}

export function SiderHoverCard() {
  const item = useHoverStore((s) => s.item)
  if (!item) {
    return null
  }
  return createPortal(
    <div
      className={styles.hoverCard}
      style={{ left: item.left, top: item.top }}
      role="tooltip"
    >
      <div className={styles.hoverTag}>{item.tag}</div>
      <div className={styles.hoverTitle}>{item.title}</div>
      <div className={styles.hoverDesc}>{item.description}</div>
    </div>,
    document.body
  )
}
