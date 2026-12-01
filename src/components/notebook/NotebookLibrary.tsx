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
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconBookOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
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
  expanded,
  setExpanded,
  busy,
  onEdit,
  onReview,
  onMark,
  onSource,
  onDelete,
}: {
  notes: StudyNote[]
  filters: Filters
  setFilters: (filters: Filters) => void
  expanded: string | null
  setExpanded: (id: string | null) => void
  busy: boolean
  onEdit: (draft: NoteDraft) => void
  onReview: (notes: StudyNote[]) => void
  onMark: (id: string, mastered: boolean) => void
  onSource: (note: StudyNote) => void
  onDelete: (note: StudyNote) => void
}) {
  const t = useTranslate()
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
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
  const exportNotes = async () => {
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
    const markdown = sections.join('\n\n') + '\n'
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
  return (
    <div className={styles.stack}>
      <div className={styles.actions}>
        <Button
          size="m"
          onClick={() =>
            onEdit(
              blankNote(
                filters.track || (filters.kind === 'vocabulary' ? 'english' : 'civil-service'),
                filters.kind || 'knowledge'
              )
            )
          }
        >
          {t('notesNew')}
        </Button>
        <Button
          size="m"
          variant="outlined"
          disabled={!queue.length}
          onClick={() => onReview(queue)}
        >
          {t('notesStartReview', { count: queue.length })}
        </Button>
        <button
          type="button"
          className={styles.export}
          disabled={!visible.length}
          onClick={() => void exportNotes()}
        >
          {t(clipboardExport ? 'notesCopyMarkdown' : 'notesExportMarkdown')}
        </button>
      </div>
      <div className={styles.filters}>
        <input
          type="search"
          aria-label={t('notesSearch')}
          placeholder={t('notesSearch')}
          value={filters.query}
          onChange={(e) => update({ query: e.target.value })}
        />
        <select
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
          aria-label={t('notesStatus')}
          value={filters.status}
          onChange={(e) => update({ status: e.target.value as Filters['status'] })}
        >
          <option value="">{t('notesAllStates')}</option>
          <option value="pending">{t('notesPending')}</option>
          <option value="mastered">{t('notesMastered')}</option>
        </select>
      </div>
      <div className={styles.categories} role="group" aria-label={t('notesCategory')}>
        {(['', ...noteKinds] as const).map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={filters.kind === kind}
            onClick={() => update({ kind })}
          >
            {t(kind ? kindLabels[kind] : 'notesAll')}
          </button>
        ))}
      </div>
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
        <ul className={styles.list}>
          {visible.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                className={styles.noteRow}
                aria-expanded={expanded === note.id}
                onClick={() => {
                  setExpanded(expanded === note.id ? null : note.id)
                  setConfirmDelete(null)
                }}
              >
                <span>
                  <strong>{note.title}</strong>
                  <small>
                    {t(studyProfiles[note.track].label)} · {t(kindLabels[note.kind])}
                  </small>
                </span>
                <small className={styles.state}>
                  {t(note.mastered ? 'notesMastered' : 'notesPending')}
                </small>
              </button>
              {expanded === note.id && (
                <div className={styles.detail}>
                  {note.cue && <div className={styles.cue}>{note.cue}</div>}
                  <Markdown
                    cacheKey={note.id}
                    content={note.body}
                    disableLink={false}
                    loading={false}
                  />
                  <div className={styles.links}>
                    <button type="button" disabled={busy} onClick={() => onEdit(note)}>
                      {t('notesEdit')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onMark(note.id, !note.mastered)}
                    >
                      {t(note.mastered ? 'notesMarkPending' : 'notesMarkMastered')}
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
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
