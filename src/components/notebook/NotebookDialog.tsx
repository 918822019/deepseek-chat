import { useCallback, useEffect, useRef, useState } from 'react'
import { clearOverlayStage, useStageStore } from '../../app/stage.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { loadSession } from '../../services/chat/db.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import type { StudyTrack } from '../../services/chat/study.js'
import { goToChat } from '../../services/tasks/store.js'
import {
  addNotes,
  deleteNote,
  editNote,
  listNotes,
  markNote,
  NoteChanged,
  type NoteDraft,
  type NoteText,
  type StudyNote,
} from '../../services/notebook/notes.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { NoteFields } from './NoteFields.js'
import { NotebookLibrary, allNotes, type Filters } from './NotebookLibrary.js'
import { NoteOrganizer } from './NoteOrganizer.js'
import { NoteReview } from './NoteReview.js'
import {
  closeNotebook,
  refreshNoteCount,
  useNotebookDialog,
  type NotebookEntry,
} from './notebookState.js'
import styles from './Notebook.module.css'

type Screen = NotebookEntry | { page: 'review'; queue: StudyNote[] }

function NoteEditor({
  initial,
  exercise,
  saving,
  onDirty,
  onSave,
  onCancel,
}: {
  initial: NoteDraft | StudyNote
  exercise?: NoteText
  saving: boolean
  onDirty: () => void
  onSave: (draft: NoteDraft, revision?: number) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<NoteDraft>(initial)
  const [revision] = useState(() => ('revision' in initial ? initial.revision : undefined))
  const [scope, setScope] = useState<'current' | 'exercise' | 'edited'>('current')
  const t = useTranslate()
  return (
    <form
      className={styles.stack}
      onSubmit={(e) => {
        e.preventDefault()
        onSave(draft, revision)
      }}
    >
      <fieldset className={styles.resetFieldset} disabled={saving}>
        {exercise && revision === undefined && scope !== 'edited' && (
          <div className={styles.scope}>
            <label>
              {t('notesExcerptScope')}
              <select
                value={scope}
                onChange={(event) => {
                  const withExercise = event.target.value === 'exercise'
                  const { title, cue, body } = withExercise ? exercise : initial
                  setScope(withExercise ? 'exercise' : 'current')
                  setDraft({ ...draft, title, cue, body })
                  onDirty()
                }}
              >
                <option value="current">{t('notesCurrentTurn')}</option>
                <option value="exercise">{t('notesWithExercise')}</option>
              </select>
            </label>
          </div>
        )}
        <NoteFields
          draft={draft}
          onChange={(next) => {
            if (next.title !== draft.title || next.cue !== draft.cue || next.body !== draft.body) {
              setScope('edited')
            }
            onDirty()
            setDraft(next)
          }}
        />
      </fieldset>
      <div className={styles.actions}>
        <Button
          type="submit"
          size="m"
          disabled={saving || !draft.title.trim() || !draft.body.trim()}
        >
          {t('notesSave')}
        </Button>
        <Button type="button" size="m" variant="outlined" disabled={saving} onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}

export function NotebookDialog() {
  const entry = useNotebookDialog((state) => state.entry)
  return entry ? <Notebook initial={entry} stageMode={false} /> : null
}

export function NotebookStageView() {
  const track = useStageStore((s) => s.notesTrack)
  return <Notebook key={track ?? 'all'} initial={{ page: 'library', track }} stageMode />
}

function Notebook({
  initial,
  stageMode,
}: {
  initial: NotebookEntry
  stageMode: boolean
}) {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [screen, setScreen] = useState<Screen>(initial)
  const [filters, setFilters] = useState<Filters>({
    ...allNotes,
    track: initial.page === 'edit' ? initial.draft.track : initial.track || '',
  })
  const [notes, setNotes] = useState<StudyNote[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [saving, setSaving] = useState(false)
  const [discard, setDiscard] = useState<'close' | 'library' | null>(null)
  const dirty = useRef(false)
  const writing = useRef(false)
  const sequence = useRef<symbol | null>(null)
  const body = useRef<HTMLDivElement>(null)

  const reload = useCallback(async () => {
    const token = Symbol()
    sequence.current = token
    try {
      const result = await listNotes()
      if (token === sequence.current) {
        setNotes(result)
        setLoadError(false)
      }
    } catch {
      if (token === sequence.current) {
        setLoadError(true)
      }
    }
  }, [])

  useEffect(() => {
    void reload()
    window.addEventListener('focus', reload)
    return () => {
      sequence.current = null
      window.removeEventListener('focus', reload)
    }
  }, [reload])

  useEffect(() => {
    body.current?.focus({ preventScroll: true })
  }, [screen.page])

  const library = (trackFilter?: StudyTrack | '') => {
    dirty.current = false
    setError(null)
    if (!stageMode) {
      closeNotebook(false)
      clearOverlayStage()
      return
    }
    if (trackFilter !== undefined) {
      setFilters((prev) => ({ ...prev, track: trackFilter }))
    }
    setScreen({ page: 'library' })
  }

  const leave = (destination: 'close' | 'library', confirmed = false) => {
    if (writing.current) {
      return
    }
    if (dirty.current && !confirmed) {
      setDiscard(destination)
      return
    }
    setDiscard(null)
    if (destination === 'close') {
      if (stageMode) {
        clearOverlayStage()
      } else {
        closeNotebook()
      }
    } else {
      library()
    }
  }

  const change = async (operation: () => Promise<unknown>) => {
    if (writing.current) {
      return false
    }
    writing.current = true
    setSaving(true)
    setError(null)
    try {
      await operation()
      await reload()
      void refreshNoteCount()
      return true
    } catch (e) {
      setError(e instanceof NoteChanged ? 'notesChanged' : 'notesWriteFailed')
      return false
    } finally {
      writing.current = false
      setSaving(false)
    }
  }

  const save = async (draft: NoteDraft, revision?: number) => {
    if (
      await change(async () => {
        if (revision !== undefined) {
          await editNote(draft, revision)
        } else if (!(await addNotes([draft]))) {
          throw new NoteChanged()
        }
      })
    ) {
      if (stageMode) {
        library(draft.track)
      } else {
        closeNotebook(false)
      }
      showToast({ key: 'notesSaved' })
    }
  }

  const saveSelected = async (drafts: NoteDraft[]) => {
    let count = 0
    if (
      await change(async () => {
        count = await addNotes(drafts)
      })
    ) {
      if (stageMode) {
        setFilters(allNotes)
        setScreen({ page: 'library' })
      } else {
        closeNotebook(false)
      }
      showToast({
        key: count === 1 ? 'notesSaved' : count === 0 ? 'notesAlreadySaved' : 'notesSavedCount',
        params: { count },
      })
    }
  }

  const source = async (note: StudyNote) => {
    const ref = note.source
    if (!ref) {
      return
    }
    const state = useChatStore.getState()
    if (state.importingHistory || !state.ready) {
      return
    }
    try {
      const session = state.sessionCache[ref.sessionId] ?? (await loadSession(ref.sessionId))
      const replies =
        session?.messages.filter((m) => m.role === 'assistant' && m.createdAt === ref.replyTime) ??
        []
      const target =
        replies.find((m) => m.id === ref.messageId) ??
        (replies.length === 1 ? replies[0] : undefined)
      if (!target || !useChatStore.getState().sessions.some((s) => s.id === ref.sessionId)) {
        setError('notesSourceGone')
        return
      }
      clearOverlayStage()
      goToChat()
      if (selectSession(ref.sessionId, target.id) === 'waitingForReply') {
        showToast({ key: 'chatHistorySearchWaitingForReply' })
      }
      closeNotebook(false)
    } catch {
      setError('notesSourceFailed')
    }
  }

  const title =
    screen.page === 'library'
      ? 'notesLibrary'
      : screen.page === 'edit'
        ? 'notesEditor'
        : screen.page === 'review'
          ? 'notesReview'
          : 'notesOrganize'

  const discardModal = discard ? (
    <Modal
      title={t('notesDiscard')}
      onClose={() => setDiscard(null)}
      footer={
        <>
          <Button size="m" variant="outlined" autoFocus onClick={() => setDiscard(null)}>
            {t('notesKeepEditing')}
          </Button>
          <Button size="m" variant="dangerOutlined" onClick={() => leave(discard, true)}>
            {t('notesDiscardEdits')}
          </Button>
        </>
      }
    />
  ) : null

  if (stageMode) {
    return (
      <>
        <section className={styles.stage} aria-label={t('notesLibrary')}>
          {error && (
            <p role="alert" className={styles.error} style={{ padding: '8px 24px' }}>
              {t(error)}
            </p>
          )}
          {loadError && (
            <div role="alert" className={styles.error} style={{ padding: '8px 24px' }}>
              {t('notesReadFailed')}{' '}
              <button type="button" className={styles.textButton} onClick={() => void reload()}>
                {t('retry')}
              </button>
            </div>
          )}
          {notes === null ? (
            !loadError && (
              <p role="status" style={{ padding: '24px' }}>
                {t('notesLoading')}
              </p>
            )
          ) : screen.page === 'library' ? (
            <NotebookLibrary
              notes={notes}
              filters={filters}
              setFilters={setFilters}
              busy={saving}
              mobileHeaderAction={
                isMobile ? (
                  <IconButton
                    size="m"
                    icon={<IconMenuOutline20 />}
                    aria-label={t('expandSiderbarButton')}
                    onClick={openMobileSider}
                  />
                ) : null
              }
              onEdit={(draft) => {
                setError(null)
                setScreen({ page: 'edit', draft })
              }}
              onReview={(queue) => {
                setError(null)
                setScreen({ page: 'review', queue })
              }}
              onMark={(id, mastered) => void change(() => markNote(id, mastered))}
              onDelete={(note) => void change(() => deleteNote(note))}
              onSource={(note) => void source(note)}
              onBack={clearOverlayStage}
            />
          ) : (
            <div className={styles.stageBody}>
              <div className={styles.stageSubWrap}>
                <button
                  type="button"
                  disabled={saving}
                  className={styles.back}
                  onClick={() => leave('library')}
                >
                  <TaskIcon name="back" size={14} />
                  <span>{t('notesBack')}</span>
                </button>
                {screen.page === 'edit' ? (
                  <NoteEditor
                    key={screen.draft.id}
                    initial={notes.find((n) => n.id === screen.draft.id) ?? screen.draft}
                    exercise={screen.exercise}
                    saving={saving}
                    onDirty={() => {
                      dirty.current = true
                    }}
                    onSave={(draft, rev) => void save(draft, rev)}
                    onCancel={() => leave('library')}
                  />
                ) : screen.page === 'review' ? (
                  <NoteReview
                    queue={screen.queue}
                    saving={saving}
                    onMark={(id, mastered) => change(() => markNote(id, mastered))}
                    onDone={() => library()}
                  />
                ) : null}
              </div>
            </div>
          )}
        </section>
        {discardModal}
      </>
    )
  }

  return (
    <>
      <Modal
        title={t(title)}
        closable
        className={styles.dialog}
        mainClassName={styles.main}
        onClose={() => leave('close')}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') {
            return
          }
          const items = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:enabled,input:enabled,select:enabled,textarea:enabled,summary,a[href]'
            ),
          ].filter((el) => el.getClientRects().length)
          const edge = event.shiftKey ? items[0] : items.at(-1)
          if (edge && document.activeElement === edge) {
            event.preventDefault()
            ;(event.shiftKey ? items.at(-1) : items[0])?.focus()
          }
        }}
      >
        <div ref={body} tabIndex={-1} className={styles.surface}>
          {error && (
            <p role="alert" className={styles.error}>
              {t(error)}
            </p>
          )}
          {loadError && (
            <div role="alert" className={styles.error}>
              {t('notesReadFailed')}{' '}
              <button type="button" className={styles.textButton} onClick={() => void reload()}>
                {t('retry')}
              </button>
            </div>
          )}
          {notes === null ? (
            !loadError && <p role="status">{t('notesLoading')}</p>
          ) : screen.page === 'edit' ? (
            <NoteEditor
              key={screen.draft.id}
              initial={notes.find((n) => n.id === screen.draft.id) ?? screen.draft}
              exercise={screen.exercise}
              saving={saving}
              onDirty={() => {
                dirty.current = true
              }}
              onSave={(draft, rev) => void save(draft, rev)}
              onCancel={() => leave('close')}
            />
          ) : screen.page === 'organize' ? (
            <NoteOrganizer
              session={screen.session}
              track={screen.track}
              notes={notes}
              saving={saving}
              onSave={(drafts) => void saveSelected(drafts)}
              onDirty={() => {
                dirty.current = true
              }}
            />
          ) : null}
        </div>
      </Modal>
      {discardModal}
    </>
  )
}
