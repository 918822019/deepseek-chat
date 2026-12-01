import { useTranslate } from '../../i18n/index.js'
import { studyProfiles, studyTracks } from '../../services/chat/study.js'
import {
  kindLabels,
  noteKinds,
  type NoteDraft,
  type NoteKind,
} from '../../services/notebook/notes.js'
import styles from './Notebook.module.css'

const fields = {
  knowledge: ['notesCue', 'notesKeyPoints'],
  mistake: ['notesQuestion', 'notesCorrection'],
  vocabulary: ['notesWordCue', 'notesWordAnswer'],
} as const

export function NoteFields({
  draft,
  onChange,
}: {
  draft: NoteDraft
  onChange: (draft: NoteDraft) => void
}) {
  const t = useTranslate()
  const [front, back] = fields[draft.kind]
  return (
    <div className={styles.fields}>
      <div className={styles.fieldPair}>
        <label>
          {t('studyDirection')}
          <select
            value={draft.track}
            onChange={(e) => onChange({ ...draft, track: e.target.value as NoteDraft['track'] })}
          >
            {studyTracks.map((track) => (
              <option key={track} value={track}>
                {t(studyProfiles[track].label)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('notesCategory')}
          <select
            value={draft.kind}
            onChange={(e) => onChange({ ...draft, kind: e.target.value as NoteKind })}
          >
            {noteKinds.map((kind) => (
              <option key={kind} value={kind}>
                {t(kindLabels[kind])}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t('notesTitle')}
        <input
          required
          value={draft.title}
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        {t(front)}
        <textarea
          rows={2}
          value={draft.cue}
          onChange={(e) => onChange({ ...draft, cue: e.target.value })}
        />
      </label>
      <label>
        {t(back)}
        <textarea
          required
          rows={6}
          value={draft.body}
          onChange={(e) => onChange({ ...draft, body: e.target.value })}
        />
      </label>
    </div>
  )
}
