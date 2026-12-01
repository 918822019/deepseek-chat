import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { kindLabels, type StudyNote } from '../../services/notebook/notes.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './Notebook.module.css'

export function NoteReview({
  queue,
  saving,
  onMark,
  onDone,
}: {
  queue: StudyNote[]
  saving: boolean
  onMark: (id: string, mastered: boolean) => Promise<boolean>
  onDone: () => void
}) {
  const t = useTranslate()
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [learned, setLearned] = useState(0)
  const note = queue[index]
  const advance = async (mastered: boolean) => {
    if (await onMark(note.id, mastered)) {
      if (mastered) {
        setLearned((n) => n + 1)
      }
      setRevealed(false)
      setIndex((n) => n + 1)
    }
  }
  if (!note) {
    return (
      <div className={styles.empty} role="status">
        <h3>{t('notesReviewDone')}</h3>
        <p>{t('notesReviewResult', { learned, remaining: queue.length - learned })}</p>
        <Button size="m" onClick={onDone}>
          {t('notesBack')}
        </Button>
      </div>
    )
  }
  return (
    <div className={styles.stack}>
      <div className={styles.reviewCard} aria-live="polite">
        <small>
          {t('notesReviewProgress', { current: index + 1, total: queue.length })} ·{' '}
          {t(kindLabels[note.kind])}
        </small>
        <div className={styles.cue}>{note.cue || note.title}</div>
        {revealed && (
          <div className={styles.answer}>
            <Markdown cacheKey={note.id} content={note.body} disableLink={false} loading={false} />
          </div>
        )}
      </div>
      <div className={styles.actions}>
        {revealed ? (
          <>
            <Button
              size="m"
              variant="outlined"
              disabled={saving}
              onClick={() => void advance(false)}
            >
              {t('notesReviewAgain')}
            </Button>
            <Button size="m" disabled={saving} onClick={() => void advance(true)}>
              {t('notesMastered')}
            </Button>
          </>
        ) : (
          <Button size="m" onClick={() => setRevealed(true)}>
            {t('notesReveal')}
          </Button>
        )}
      </div>
    </div>
  )
}
