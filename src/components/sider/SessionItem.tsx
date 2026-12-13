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
import { studyProfiles } from '../../services/chat/study.js'
import { IconButton } from '../base/IconButton.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { showToast } from '../base/toastState.js'
import { Menu } from '../base/Menu.js'
import { hideSiderHover, showSiderHover } from './HoverSummary.js'
import { closeMobileSider } from './mobileSiderState.js'
import { toggleSessionPin, usePinnedSessions } from '../../services/chat/pinnedSessions.js'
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
  const displayTitle = sessionDisplayTitle(session) || t('untitledChat')
  const pinned = usePinnedSessions((state) => state.ids.includes(session.id))
  const streaming = useChatStore((state) => Object.hasOwn(state.streaming, session.id))
  const status = useChatStore((state) => state.overviewStatus[session.id])
  const cannotGenerate =
    useChatStore((state) => state.importingHistory) || streaming || status === 'chatOverviewWorking'
  const summary = session.overview?.sentences.join(' ')
  const sourceCount = session.overview?.searchSourceCount
  const preview = status === 'chatOverviewWorking' ? t(status) : summary || (status && t(status))

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      const next = title.trim()
      if (!next) {
        showToast({ key: 'chatTitleEmpty', type: 'error' })
      } else if (next !== displayTitle) {
        renameSession(session.id, next)
        const renamed = useChatStore.getState().sessions.some(
          (item) => item.id === session.id && item.title === next
        )
        showToast(renamed ? { key: 'chatRenamed' } : { key: 'chatActionFailed', type: 'error' })
      }
    }
    return (
      <input
        className={styles.renameInput}
        aria-label={t('sessionItemMenuRenameOption')}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            setEditing(false)
          }
        }}
      />
    )
  }

  const tagParts = [t('siderHoverChatTag')]
  if (session.studyTrack) {
    tagParts.push(t(studyProfiles[session.studyTrack].label))
  }
  if (sourceCount) {
    tagParts.push(t('chatOverviewSourceCount', { count: sourceCount }))
  }
  const hoverText = preview || ''

  return (
    <div
      className={clsx(styles.item, active && styles.active)}
      onMouseEnter={(event) => {
        if (hoverText) {
          showSiderHover(event.currentTarget, tagParts.join(' · '), displayTitle, hoverText)
        }
      }}
      onMouseLeave={hideSiderHover}
    >
      <button
        type="button"
        className={styles.label}
        aria-current={active ? 'page' : undefined}
        aria-label={streaming ? displayTitle + ' · ' + t('sessionGenerating') : displayTitle}
        aria-describedby={hoverText ? overviewDescriptionId : undefined}
        onClick={() => {
          hideSiderHover()
          onOpen?.()
          selectSession(session.id)
          closeMobileSider()
        }}
      >
        {pinned && <TaskIcon name="pin" size={14} />}
        {streaming && <span className="chat-stream-dot" aria-hidden="true" />}
        <span className={styles.title} title={hoverText ? undefined : displayTitle}>
          {displayTitle}
        </span>
      </button>
      {hoverText ? (
        <span id={overviewDescriptionId} hidden>
          {hoverText}
        </span>
      ) : null}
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
              key: 'pin',
              label: t(pinned ? 'sessionUnpin' : 'sessionPin'),
              icon: <TaskIcon name="pin" size={16} />,
              onSelect: () => {
                toggleSessionPin(session.id)
                showToast({ key: pinned ? 'chatUnpinned' : 'chatPinned' })
              },
            },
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
          {({ toggle, open }) => (
            <IconButton
              size="xs"
              icon={<IconEllipsisOutline16 />}
              aria-label={t('more')}
              aria-expanded={open}
              aria-haspopup="menu"
              onClick={() => {
                hideSiderHover()
                toggle()
              }}
            />
          )}
        </Menu>
      </div>
    </div>
  )
})
