import clsx from 'clsx'
import { useId, useRef, type KeyboardEventHandler, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from './icons.js'
import { IconButton } from './IconButton.js'
import { useDialogFocus } from './useDialogFocus.js'
import styles from './Modal.module.css'

/** 遮罩 + 居中卡片，Esc / 点遮罩关闭 */
export const Modal = ({
  title,
  ariaLabel,
  children,
  footer,
  closable = false,
  className,
  mainClassName,
  onClose,
  onKeyDown,
}: {
  title?: ReactNode
  ariaLabel?: string
  children?: ReactNode
  footer?: ReactNode
  /** 标题栏右侧显示关闭按钮 */
  closable?: boolean
  className?: string
  /** 内容区的 class */
  mainClassName?: string
  onClose: () => void
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
}) => {
  const t = useTranslate()
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  useDialogFocus(dialog, true, onClose)

  return createPortal(
    <div
      className={styles.overlay}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        className={clsx(styles.content, className)}
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel : undefined}
        onKeyDown={onKeyDown}
      >
        {title || closable ? (
          <div className={clsx(styles.header, 'dsw-modal-header')}>
            <div id={titleId} className={styles.title}>
              {title}
            </div>
            {closable ? (
              <IconButton
                className={styles.close}
                tone="primary"
                icon={<IconCloseOutline16 />}
                aria-label={t('close')}
                onClick={onClose}
              />
            ) : null}
          </div>
        ) : null}
        {children ? <div className={clsx(styles.main, mainClassName)}>{children}</div> : null}
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}
