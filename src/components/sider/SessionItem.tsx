import clsx from 'clsx'
import { memo, useId, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconEditOutline16,
  IconEllipsisOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import {
  renameSession,
  selectSession,
  summarizeSession,
  useChatStore,
} from '../../services/chat/store.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

export const SessionItem = memo(function SessionItem({
  session,
  active,
  onOpen,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  onOpen?: () => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const overviewDescriptionId = useId()
  const savedTitle = session.title?.trim()
  const displayTitle = sessionDisplayTitle(session) || t('untitledChat')
  const wrapTopic = !savedTitle && displayTitle.length > 24
  const status = useChatStore((state) => state.overviewStatus[session.id])
  const cannotGenerate =
    useChatStore((state) => state.importingHistory || Object.hasOwn(state.streaming, session.id)) ||
    status === 'chatOverviewWorking'
  const summary = session.overview?.sentences.join(' ')
  const sourceCount = session.overview?.searchSourceCount
  const preview = status === 'chatOverviewWorking' ? t(status) : summary || (status && t(status))

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== savedTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(
        styles.item,
        active && styles.active,
        wrapTopic && styles.wrapTopic,
        preview && styles.withPreview
      )}
    >
      <button
        type="button"
        className={styles.label}
        aria-current={active ? 'page' : undefined}
        aria-label={displayTitle}
        aria-describedby={sourceCount || preview ? overviewDescriptionId : undefined}
        onClick={() => {
          onOpen?.()
          selectSession(session.id)
          closeMobileSider()
        }}
      >
        <span className={styles.title} title={displayTitle}>
          {displayTitle}
        </span>
        {sourceCount || preview ? (
          <span id={overviewDescriptionId}>
            {sourceCount ? (
              <span className={styles.sources}>
                {t('chatOverviewSourceCount', { count: sourceCount })}
              </span>
            ) : null}
            {preview && (
              <span className={styles.preview} title={summary} role={status ? 'status' : undefined}>
                {preview}
              </span>
            )}
          </span>
        ) : null}
      </button>
      <div className={styles.action}>
        <Menu
          options={[
            ...(!cannotGenerate
              ? [
                  {
                    key: 'overview',
                    label: t(session.overview ? 'chatOverviewRefresh' : 'chatOverviewGenerate'),
                    icon: <IconRefreshOutline16 />,
                    onSelect: () => void summarizeSession(session.id),
                  },
                ]
              : []),
            {
              key: 'rename',
              label: t('sessionItemMenuRenameOption'),
              icon: <IconEditOutline16 />,
              onSelect: () => setEditing(true),
            },
            {
              key: 'delete',
              label: t('delete'),
              icon: <IconTrashOutline16 />,
              danger: true,
              onSelect: onDelete,
            },
          ]}
        >
          {({ toggle }) => (
            <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
          )}
        </Menu>
      </div>
    </div>
  )
})
