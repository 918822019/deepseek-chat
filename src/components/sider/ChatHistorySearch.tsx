import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  searchChatHistory,
  type ChatHistorySearchResult,
} from '../../services/chat/historySearch.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { IconCloseOutline16, IconSearchOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './ChatHistorySearch.module.css'

type SearchState = {
  query: string
  response: Awaited<ReturnType<typeof searchChatHistory>> | null
}

const HighlightedExcerpt = ({ excerpt }: { excerpt: ChatHistorySearchResult['excerpt'] }) => (
  <>
    {excerpt.before}
    <mark className={styles.match}>{excerpt.match}</mark>
    {excerpt.after}
  </>
)

export const ChatHistorySearch = ({
  onClose,
  onSelect,
}: {
  onClose: () => void
  onSelect: (result: ChatHistorySearchResult) => void
}) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const [track, setTrack] = useState<'all' | 'civil-service' | 'english' | 'free'>('all')
  const [index, setIndex] = useState(-1)
  const listId = useId()
  const scoped = useMemo(
    () =>
      sessions.filter(
        (session) =>
          track === 'all' ||
          (track === 'free'
            ? !session.studyTrack || session.studyTrack === 'general'
            : session.studyTrack === track)
      ),
    [sessions, track]
  )
  const [input, setInput] = useState('')
  const [search, setSearch] = useState<SearchState | null>(null)
  const [attempt, setAttempt] = useState(0)
  const untitled = t('untitledChat')
  const query = input.trim()
  const current = search?.query === query ? search : null
  const response = current?.response
  const results: ChatHistorySearchResult[] = query
    ? (response?.results ?? [])
    : scoped.slice(0, 5).map((session) => {
        const title = sessionDisplayTitle(session) || untitled
        return {
          sessionId: session.id,
          role: 'title',
          title,
          excerpt: { before: title, match: '', after: '' },
        }
      })
  const active = results[index] ? index : -1
  const resultId = (row: number) => listId + '-' + row

  useEffect(() => {
    setSearch(null)
    if (!query) {
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const complete = (response: SearchState['response']) => {
        if (!controller.signal.aborted) {
          setSearch({ query, response })
        }
      }
      void searchChatHistory(scoped, query, untitled, controller.signal).then(complete, () =>
        complete(null)
      )
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, scoped, untitled, attempt])

  return (
    <Modal
      ariaLabel={t('chatHistorySearch')}
      className={styles.dialog}
      onClose={onClose}
    >
      <div className={styles.field}>
        <IconSearchOutline16 />
        <input
          autoFocus
          type="search"
          aria-label={t('chatHistorySearchPlaceholder')}
          placeholder={t('chatHistorySearchPlaceholder')}
          value={input}
          role="combobox"
          aria-controls={results.length ? listId : undefined}
          aria-expanded={results.length > 0}
          aria-activedescendant={active >= 0 ? resultId(active) : undefined}
          onChange={(event) => {
            setIndex(-1)
            setInput(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !results.length) {
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              onSelect(results[Math.max(0, active)])
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              const next =
                active < 0 && step < 0
                  ? results.length - 1
                  : (active + step + results.length) % results.length
              setIndex(next)
              document.getElementById(resultId(next))?.scrollIntoView({ block: 'nearest' })
            }
          }}
        />
        <span className={styles.limitHint}>{t('searchLimitHint')}</span>
        <button type="button" aria-label={t('close')} onClick={onClose}>
          <IconCloseOutline16 />
        </button>
      </div>
      <div className={styles.filters} role="group" aria-label={t('historyFilter')}>
        {(
          [
            ['all', 'uxAll'],
            ['civil-service', 'studyCivilService'],
            ['english', 'studyEnglish'],
            ['free', 'historyFree'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={track === value}
            onClick={() => {
              if (value === track) {
                return
              }
              setIndex(-1)
              setSearch(null)
              setTrack(value)
            }}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {!query && results.length > 0 && <div className={styles.status}>{t('historyRecent')}</div>}
      <div className={styles.results} aria-busy={!!query && !current}>
        {query && !current ? (
          <p className={styles.status} role="status">
            {t('chatHistorySearching')}
          </p>
        ) : query && !response ? (
          <div className={styles.failure}>
            <p className={styles.status} role="alert">
              {t('chatHistorySearchFailed')}
            </p>
            <Button variant="outlined" size="s" onClick={() => setAttempt(attempt + 1)}>
              {t('retry')}
            </Button>
          </div>
        ) : results.length === 0 ? (
          <p className={styles.status} role="status">
            {t(!query && !sessions.length ? 'historyNoChats' : 'chatHistorySearchEmpty')}
          </p>
        ) : (
          <>
            <ul
              className={styles.list}
              id={listId}
              role="listbox"
              aria-label={t('chatHistorySearch')}
            >
              {results.map((result, row) => (
                <li key={JSON.stringify([result.sessionId, result.messageId])} role="presentation">
                  <button
                    id={resultId(row)}
                    role="option"
                    aria-selected={active === row}
                    type="button"
                    className={styles.result}
                    onClick={() => onSelect(result)}
                  >
                    <span className={styles.resultTop}>
                      <span className={styles.title} title={result.title}>
                        {result.role === 'title' ? (
                          <HighlightedExcerpt excerpt={result.excerpt} />
                        ) : (
                          result.title
                        )}
                      </span>
                      {result.role !== 'title' && result.otherBranch ? (
                        <span className={`${styles.branchTag} ${styles.branchTagOther}`}>
                          {t('chatHistorySearchOtherBranch')}
                        </span>
                      ) : null}
                    </span>
                    {result.role !== 'title' ? (
                      <span className={styles.excerpt}>
                        {t(
                          result.role === 'user'
                            ? 'chatHistorySearchUser'
                            : 'chatHistorySearchAssistant'
                        )}
                        {' · '}
                        <HighlightedExcerpt excerpt={result.excerpt} />
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
            {response?.limited ? (
              <p className={styles.status} role="status">
                {t('chatHistorySearchLimited', { count: results.length })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  )
}
