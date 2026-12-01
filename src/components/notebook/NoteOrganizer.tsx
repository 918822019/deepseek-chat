import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { studyProfiles, type StudyTrack } from '../../services/chat/study.js'
import type { Session } from '../../services/chat/types.js'
import { kindLabels, type NoteDraft, type StudyNote } from '../../services/notebook/notes.js'
import { organizeNotes, studyRounds } from '../../services/notebook/organize.js'
import { Button } from '../base/Button.js'
import { ensureModelConnection } from '../settings/settingsDialogState.js'
import { NoteFields } from './NoteFields.js'
import styles from './Notebook.module.css'

export function NoteOrganizer({
  session,
  track,
  notes,
  saving,
  onSave,
  onDirty,
}: {
  session: Session
  track: StudyTrack
  notes: StudyNote[]
  saving: boolean
  onSave: (drafts: NoteDraft[]) => void
  onDirty: () => void
}) {
  const t = useTranslate()
  const rounds = useMemo(() => studyRounds(session, track), [session, track])
  const [drafts, setDrafts] = useState<NoteDraft[] | null>(null)
  const [checked, setChecked] = useState(new Set<string>())
  const [progress, setProgress] = useState('')
  const [failed, setFailed] = useState(false)
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  const savedIds = new Set(notes.map((note) => note.id))
  const selected = drafts?.filter((d) => checked.has(d.id) && !savedIds.has(d.id)) ?? []
  const generate = async () => {
    if (!rounds.length || running.current || !ensureModelConnection()) {
      return
    }
    const controller = new AbortController()
    running.current = controller
    setFailed(false)
    try {
      const result = await organizeNotes(rounds, track, controller.signal, (current, total) =>
        setProgress(t('notesGenerating', { current, total }))
      )
      if (!controller.signal.aborted) {
        setDrafts(result)
        setChecked(new Set(result.map((d) => d.id)))
      }
    } catch {
      if (!controller.signal.aborted) {
        setFailed(true)
      }
    } finally {
      if (running.current === controller) {
        running.current = null
        if (!controller.signal.aborted) {
          setProgress('')
        }
      }
    }
  }
  return (
    <div className={styles.stack}>
      <p className={styles.intro}>
        {t('notesOrganizeHint', { track: t(studyProfiles[track].label), count: rounds.length })}
      </p>
      {failed && (
        <p role="alert" className={styles.error}>
          {t('notesGenerateFailed')}
        </p>
      )}
      {drafts === null ? (
        <div className={styles.actions}>
          {progress ? (
            <>
              <span role="status">{progress}</span>
              <Button
                size="s"
                variant="outlined"
                onClick={() => {
                  running.current?.abort()
                  running.current = null
                  setProgress('')
                }}
              >
                {t('cancel')}
              </Button>
            </>
          ) : (
            <Button size="m" disabled={!rounds.length} onClick={() => void generate()}>
              {t(failed ? 'retry' : 'notesGenerate')}
            </Button>
          )}
        </div>
      ) : (
        <>
          {drafts.length === 0 && <p role="status">{t('notesNoProposals')}</p>}
          {drafts.map((draft) => {
            const saved = savedIds.has(draft.id)
            return (
              <div className={styles.proposal} key={draft.id}>
                <input
                  type="checkbox"
                  aria-label={t('notesSelectCard', { title: draft.title })}
                  disabled={saved || saving}
                  checked={!saved && checked.has(draft.id)}
                  onChange={(event) => {
                    const next = new Set(checked)
                    if (event.target.checked) {
                      next.add(draft.id)
                    } else {
                      next.delete(draft.id)
                    }
                    setChecked(next)
                  }}
                />
                <details>
                  <summary>
                    <strong>{draft.title}</strong>
                    <small>{t(saved ? 'notesAlreadySaved' : kindLabels[draft.kind])}</small>
                  </summary>
                  {saved ? (
                    <p>{draft.body}</p>
                  ) : (
                    <fieldset disabled={saving} className={styles.resetFieldset}>
                      <NoteFields
                        draft={draft}
                        onChange={(next) => {
                          onDirty()
                          setDrafts(
                            (items) =>
                              items?.map((item) => (item.id === next.id ? next : item)) ?? null
                          )
                        }}
                      />
                    </fieldset>
                  )}
                </details>
              </div>
            )
          })}
          {drafts.length > 0 && (
            <div className={styles.actions}>
              <Button
                size="m"
                disabled={
                  saving ||
                  !selected.length ||
                  selected.some((d) => !d.title.trim() || !d.body.trim())
                }
                onClick={() => onSave(selected)}
              >
                {t('notesSaveSelected', { count: selected.length })}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
