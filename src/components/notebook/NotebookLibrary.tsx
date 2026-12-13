import clsx from 'clsx'
import { Capacitor } from '@capacitor/core'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { studyProfiles, studyTracks, type StudyTrack } from '../../services/chat/study.js'
import { isMacDesktop } from '../../services/desktopBridge.js'
import {
  blankNote,
  kindLabels,
  noteKinds,
  type NoteDraft,
  type NoteKind,
  type StudyNote,
} from '../../services/notebook/notes.js'
import { openPublishDialog } from '../../services/remotePublish.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconBookOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import styles from './Notebook.module.css'

export type Filters = {
  track: StudyTrack | ''
  kind: NoteKind | ''
  status: '' | 'pending' | 'mastered'
  query: string
}
export const allNotes: Filters = { track: '', kind: '', status: '', query: '' }

export function NotebookLibrary({
  notes,
  filters,
  setFilters,
  busy,
  onEdit,
  onReview,
  onMark,
  onSource,
  onDelete,
  onBack,
  mobileHeaderAction,
}: {
  notes: StudyNote[]
  filters: Filters
  setFilters: (filters: Filters) => void
  busy: boolean
  onEdit: (draft: NoteDraft) => void
  onReview: (notes: StudyNote[]) => void
  onMark: (id: string, mastered: boolean) => void
  onSource: (note: StudyNote) => void
  onDelete: (note: StudyNote) => void
  onBack?: () => void
  mobileHeaderAction?: React.ReactNode
}) {
  const t = useTranslate()
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [quizMode, setQuizMode] = useState(false)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({})
  const update = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch })

  const visible = useMemo(() => {
    const query = filters.query.trim().toLocaleLowerCase()
    return notes.filter(
      (n) =>
        (!filters.track || n.track === filters.track) &&
        (!filters.kind || n.kind === filters.kind) &&
        (!filters.status || n.mastered === (filters.status === 'mastered')) &&
        (!query ||
          [n.title, n.cue, n.body].some((value) => value.toLocaleLowerCase().includes(query)))
    )
  }, [notes, filters])

  const queue = visible.filter((n) => !n.mastered || filters.status === 'mastered').toReversed()
  const clipboardExport = Capacitor.getPlatform() === 'android' || isMacDesktop()

  const buildNotesMarkdown = () => {
    const sections = ['# ' + t('notesLibrary')]
    for (const track of studyTracks) {
      for (const kind of noteKinds) {
        const group = visible.filter((n) => n.track === track && n.kind === kind)
        if (!group.length) {
          continue
        }
        sections.push('## ' + t(studyProfiles[track].label) + ' · ' + t(kindLabels[kind]))
        for (const note of group) {
          sections.push(
            '### ' + note.title.replace(/[\r\n]+/g, ' '),
            t(note.mastered ? 'notesMastered' : 'notesPending')
          )
          if (note.cue) {
            sections.push(note.cue)
          }
          sections.push(note.body)
        }
      }
    }
    return sections.join('\n\n') + '\n'
  }

  const exportNotes = async () => {
    const markdown = buildNotesMarkdown()
    if (clipboardExport) {
      showToast({ key: (await copyText(markdown)) ? 'copied' : 'notesExportFailed' })
    } else {
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = t('notesLibrary') + '.md'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    }
  }

  const publishSingleNote = (note: StudyNote) => {
    const lines = [
      '# ' + note.title.replace(/[\r\n]+/g, ' '),
      '',
      `- ${t(kindLabels[note.kind])} · ${t(studyProfiles[note.track].label)} · ${t(note.mastered ? 'notesMastered' : 'notesPending')}`,
      '',
    ]
    if (note.cue) {
      lines.push('> ' + note.cue.replace(/\r?\n/g, '\n> '), '')
    }
    lines.push(note.body.trim(), '')
    openPublishDialog({
      kind: 'notes',
      title: note.title,
      summary: note.cue || '',
      content: lines.join('\n'),
      sourceRef: 'note:' + note.id,
    })
  }

  return (
    <>
      <header className={styles.stageHead}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {mobileHeaderAction}
          {onBack && (
            <Button size="s" variant="outlined" onClick={onBack}>
              <TaskIcon name="back" size={14} />
              {t('backLabel')}
            </Button>
          )}
          <div>
            <h1 className={styles.stageHeadTitle}>{t('notesLibrary')}</h1>
            <p className={styles.stageHeadSub}>{t('notesStageSubtitle')}</p>
          </div>
        </div>
        <div className={styles.stageHeadActions}>
          <button
            type="button"
            className={clsx(styles.pillToggle, quizMode && styles.pillToggleOn)}
            aria-pressed={quizMode}
            onClick={() => {
              setQuizMode(!quizMode)
              setRevealedIds({})
            }}
          >
            {t('notesFlashcardMode')}
          </button>
          <Button
            size="s"
            variant="outlined"
            disabled={!queue.length}
            onClick={() => onReview(queue)}
          >
            {t('notesStartReview', { count: queue.length })}
          </Button>
          <Button
            size="s"
            variant="outlined"
            onClick={() =>
              onEdit(
                blankNote(
                  filters.track || (filters.kind === 'vocabulary' ? 'english' : 'civil-service'),
                  filters.kind || 'knowledge'
                )
              )
            }
          >
            + {t('notesNew')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            disabled={!visible.length}
            onClick={() => void exportNotes()}
          >
            {t(clipboardExport ? 'notesCopyMarkdown' : 'notesExportMarkdown')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            disabled={!visible.length}
            onClick={() =>
              openPublishDialog({
                kind: 'notes',
                title: t('notesLibrary'),
                content: buildNotesMarkdown(),
                sourceRef: 'notes:collection',
              })
            }
          >
            <TaskIcon name="globe" size={14} />
            {t('publishAction')}
          </Button>
        </div>
      </header>

      <div className={styles.filterBar}>
        <div className={styles.filterLeft}>
          <span className={styles.filterLabel}>{t('notesCategory')}:</span>
          {(['', ...noteKinds] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              className={clsx(styles.catBtn, filters.kind === kind && styles.catBtnActive)}
              aria-pressed={filters.kind === kind}
              onClick={() => update({ kind })}
            >
              {t(kind ? kindLabels[kind] : 'notesAll')}
            </button>
          ))}
          <select
            className={styles.filterSelect}
            aria-label={t('studyDirection')}
            value={filters.track}
            onChange={(e) => update({ track: e.target.value as Filters['track'] })}
          >
            <option value="">{t('notesAllTracks')}</option>
            {studyTracks.map((track) => (
              <option key={track} value={track}>
                {t(studyProfiles[track].label)}
              </option>
            ))}
          </select>
          <select
            className={styles.filterSelect}
            aria-label={t('notesStatus')}
            value={filters.status}
            onChange={(e) => update({ status: e.target.value as Filters['status'] })}
          >
            <option value="">{t('notesAllStates')}</option>
            <option value="pending">{t('notesPending')}</option>
            <option value="mastered">{t('notesMastered')}</option>
          </select>
        </div>
        <input
          type="search"
          className={styles.filterSearch}
          aria-label={t('notesSearch')}
          placeholder={t('notesSearch')}
          value={filters.query}
          onChange={(e) => update({ query: e.target.value })}
        />
      </div>

      <div className={styles.stageBody}>
        {!visible.length ? (
          <div className={styles.empty}>
            <IconBookOutline16 />
            <h3>{t(notes.length ? 'notesNoMatch' : 'notesEmpty')}</h3>
            {notes.length ? (
              <button
                type="button"
                className={styles.textButton}
                onClick={() => setFilters(allNotes)}
              >
                {t('notesResetFilters')}
              </button>
            ) : (
              <p>{t('notesEmptyHint')}</p>
            )}
          </div>
        ) : (
          <div className={styles.cardGrid}>
            {visible.map((note) => {
              const revealed = !quizMode || Boolean(revealedIds[note.id])
              return (
                <article key={note.id} className={styles.noteCard}>
                  <div className={styles.noteCardMain}>
                    <div className={styles.noteCardTop}>
                      <span className={styles.noteCardTag}>
                        {t(kindLabels[note.kind])} · {t(studyProfiles[note.track].label)}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        className={clsx(
                          styles.noteCardStatus,
                          note.mastered ? styles.noteCardStatusOk : styles.noteCardStatusWarn
                        )}
                        title={t(note.mastered ? 'notesMarkPending' : 'notesMarkMastered')}
                        onClick={() => onMark(note.id, !note.mastered)}
                      >
                        {t(note.mastered ? 'notesMastered' : 'notesPending')}
                      </button>
                    </div>
                    <h2 className={styles.noteCardTitle}>{note.title}</h2>
                    {note.cue ? <div className={styles.noteCardCue}>{note.cue}</div> : null}
                    {revealed ? (
                      <div className={styles.noteCardBody}>
                        <Markdown
                          cacheKey={note.id}
                          content={note.body}
                          disableLink={false}
                          loading={false}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={styles.noteCardRevealBtn}
                        onClick={() =>
                          setRevealedIds((prev) => ({ ...prev, [note.id]: true }))
                        }
                      >
                        {t('notesRevealCard')}
                      </button>
                    )}
                  </div>
                  <div className={styles.links}>
                    <button type="button" disabled={busy} onClick={() => onEdit(note)}>
                      {t('notesEdit')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => publishSingleNote(note)}>
                      {t('publishShort')}
                    </button>
                    {note.source && (
                      <button type="button" disabled={busy} onClick={() => onSource(note)}>
                        {t('notesSource')}
                      </button>
                    )}
                    {confirmDelete === note.id ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          className={styles.danger}
                          onClick={() => onDelete(note)}
                        >
                          {t('notesDeleteConfirm')}
                        </button>
                        <button type="button" onClick={() => setConfirmDelete(null)}>
                          {t('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDelete(note.id)}
                      >
                        {t('delete')}
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </>
  )
}
