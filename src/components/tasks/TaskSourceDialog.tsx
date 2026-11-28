import { useLayoutEffect, useId, useRef, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './Workbench.module.css'

export function TaskSourceDialog({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const t = useTranslate()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        document.activeElement === document.body
      ) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      className={styles.sourceDialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className={styles.dialogFrame}>
        <header className={styles.dialogHeader}>
          <h2 id={titleId}>{title}</h2>
          <IconButton
            size="m"
            icon={<IconCloseOutline16 />}
            aria-label={t('close')}
            onClick={onClose}
          />
        </header>
        <div className={styles.dialogBody}>{children}</div>
      </div>
    </dialog>
  )
}
