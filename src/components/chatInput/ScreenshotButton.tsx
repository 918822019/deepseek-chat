import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { captureScreenFrame, cropScreenshot, type ScreenRegion } from '../../services/screenshot.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconScreenshotOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import styles from './ScreenshotButton.module.css'

export function ScreenshotButton({ onAttach }: { onAttach: (file: File) => void }) {
  const t = useTranslate()
  const request = useRef<AbortController | null>(null)
  const [frame, setFrame] = useState<HTMLCanvasElement | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => () => request.current?.abort(), [])

  function close() {
    request.current?.abort()
    request.current = null
    setFrame(null)
    setBusy(false)
  }

  async function capture() {
    if (request.current) {
      return
    }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const snapshot = await captureScreenFrame(controller.signal)
      if (controller.signal.aborted) {
        return
      }
      setFrame(snapshot)
      setBusy(false)
    } catch (error) {
      if (controller.signal.aborted) {
        return
      }
      if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
        showToast({ key: 'screenshotFailed' })
      }
      close()
    }
  }

  async function attach(region: ScreenRegion) {
    const signal = request.current?.signal
    if (!frame || !signal || busy) {
      return
    }
    setBusy(true)
    try {
      const file = await cropScreenshot(frame, region)
      if (signal.aborted) {
        return
      }
      onAttach(file)
      close()
    } catch {
      if (signal.aborted) {
        return
      }
      close()
      showToast({ key: 'screenshotFailed' })
    }
  }

  return (
    <>
      <IconButton
        size="m"
        tone="primary"
        icon={<IconScreenshotOutline16 />}
        tooltip={t('takeScreenshot')}
        aria-haspopup="dialog"
        aria-busy={busy}
        onClick={() => void capture()}
      />
      {frame && <ScreenshotSelection frame={frame} busy={busy} onAttach={attach} onClose={close} />}
    </>
  )
}

function ScreenshotSelection({
  frame,
  busy,
  onAttach,
  onClose,
}: {
  frame: HTMLCanvasElement
  busy: boolean
  onAttach: (region: ScreenRegion) => void
  onClose: () => void
}) {
  const t = useTranslate()
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const [region, setRegion] = useState<ScreenRegion | null>(null)

  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal || !preview.current) {
      return
    }
    preview.current.appendChild(frame)
    modal.showModal()
    return () => {
      modal.close()
      frame.remove()
    }
  }, [frame])

  function pixel(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.round(
        Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * frame.width
      ),
      y: Math.round(
        Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * frame.height
      ),
    }
  }

  function updateRegion(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (start?.id !== event.pointerId) {
      return
    }
    const end = pixel(event)
    const width = Math.abs(end.x - start.x)
    const height = Math.abs(end.y - start.y)
    setRegion(
      width && height
        ? {
            x: Math.min(start.x, end.x),
            y: Math.min(start.y, end.y),
            width,
            height,
          }
        : null
    )
  }

  function confirm() {
    if (region && !drag.current && !busy) {
      onAttach(region)
    }
  }

  function cancelDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === event.pointerId) {
      drag.current = null
      setRegion(null)
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-label={t('takeScreenshot')}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className={styles.viewport}>
        <div
          className={styles.surface}
          tabIndex={-1}
          style={{ width: `min(100cqw, ${(100 * frame.width) / frame.height}cqh)` }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              confirm()
            }
          }}
          onPointerDown={(event) => {
            if (busy || !event.isPrimary || event.button !== 0 || drag.current) {
              return
            }
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { id: event.pointerId, ...pixel(event) }
            setRegion(null)
          }}
          onPointerMove={updateRegion}
          onPointerUp={(event) => {
            if (drag.current?.id !== event.pointerId) {
              return
            }
            updateRegion(event)
            drag.current = null
          }}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
        >
          <div ref={preview} />
          {region ? (
            <div
              aria-hidden="true"
              className={styles.selection}
              style={{
                left: `${(region.x / frame.width) * 100}%`,
                top: `${(region.y / frame.height) * 100}%`,
                width: `${(region.width / frame.width) * 100}%`,
                height: `${(region.height / frame.height) * 100}%`,
              }}
            />
          ) : (
            <div aria-hidden="true" className={styles.shade} />
          )}
        </div>
      </div>
      <footer className={styles.toolbar}>
        <span className={styles.hint}>{t('screenshotDrag')}</span>
        {region && (
          <span className={styles.size}>
            {region.width} × {region.height}
          </span>
        )}
        <Button size="s" variant="outlined" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button size="s" disabled={!region || busy} onClick={confirm}>
          {t('screenshotAttach')}
        </Button>
      </footer>
    </dialog>,
    document.body
  )
}
