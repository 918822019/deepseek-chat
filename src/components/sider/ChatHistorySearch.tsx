import { useEffect, useState, type KeyboardEventHandler } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  searchChatHistory,
  type ChatHistorySearchResult,
} from '../../services/chat/historySearch.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './ChatHistorySearch.module.css'

type SearchState = {
  query: string
  response: Awaited<ReturnType<typeof searchChatHistory>> | null
}

const keepFocusInSearch: KeyboardEventHandler<HTMLDivElement> = (event) => {
  if (event.key !== 'Tab') {
    return
  }
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled)'
  )
  const first = controls[0]
  const last = controls[controls.length - 1]
  if (event.shiftKey ? event.target === first : event.target === last) {
    event.preventDefault()
    const next = event.shiftKey ? last : first
    next?.focus()
  }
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
  const [input, setInput] = useState('')
  const [search, setSearch] = useState<SearchState | null>(null)
  const [attempt, setAttempt] = useState(0)
  const untitled = t('untitledChat')
  const query = input.trim()
  const current = search?.query === query ? search : null
  const response = current?.response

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
      void searchChatHistory(sessions, query, untitled, controller.signal).then(complete, () =>
        complete(null)
      )
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, sessions, untitled, attempt])

  return (
    <Modal
      title={t('chatHistorySearch')}
      closable
      className={styles.dialog}
      onClose={onClose}
      onKeyDown={keepFocusInSearch}
    >
      <div className={styles.field}>
        <IconSearchOutline16 />
        <input
          autoFocus
          type="search"
          aria-label={t('chatHistorySearchPlaceholder')}
          placeholder={t('chatHistorySearchPlaceholder')}
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
      </div>
      {query ? (
        <div className={styles.results} aria-busy={!current}>
          {!current ? (
            <p className={styles.status} role="status">
              {t('chatHistorySearching')}
            </p>
          ) : !response ? (
            <div className={styles.failure}>
              <p className={styles.status} role="alert">
                {t('chatHistorySearchFailed')}
              </p>
              <Button variant="outlined" size="s" onClick={() => setAttempt(attempt + 1)}>
                {t('retry')}
              </Button>
            </div>
          ) : response.results.length === 0 ? (
            <p className={styles.status} role="status">
              {t('chatHistorySearchEmpty')}
            </p>
          ) : (
            <>
              <ul className={styles.list}>
                {response.results.map((result) => (
                  <li key={JSON.stringify([result.sessionId, result.messageId])}>
                    <button
                      type="button"
                      className={styles.result}
                      onClick={() => onSelect(result)}
                    >
                      <span className={styles.title} title={result.title}>
                        {result.role === 'title' ? (
                          <HighlightedExcerpt excerpt={result.excerpt} />
                        ) : (
                          result.title
                        )}
                      </span>
                      {result.role !== 'title' ? (
                        <span className={styles.excerpt}>
                          {t(
                            result.role === 'user'
                              ? 'chatHistorySearchUser'
                              : 'chatHistorySearchAssistant'
                          )}
                          {' · '}
                          {result.otherBranch ? t('chatHistorySearchOtherBranch') + ' · ' : null}
                          <HighlightedExcerpt excerpt={result.excerpt} />
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
              {response.limited ? (
                <p className={styles.status} role="status">
                  {t('chatHistorySearchLimited', { count: response.results.length })}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </Modal>
  )
}
