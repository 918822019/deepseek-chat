import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { useChatStore } from '../../services/chat/store.js'
import { studyProfiles, studyTracks, type StudyTrack } from '../../services/chat/study.js'
import { isNoteReply } from '../../services/notebook/organize.js'
import { IconBookOutline16 } from '../base/icons.js'
import { openNotebook } from '../notebook/notebookState.js'
import styles from './StudyPanel.module.css'

const followUps = [
  ['studyHint', 'studyHintPrompt'],
  ['studyExplain', 'studyExplainPrompt'],
  ['studySimilar', 'studySimilarPrompt'],
  ['studyReview', 'studyReviewPrompt'],
] as const

export const StudyPanel = ({
  id,
  sessionId,
  track,
  disabled,
  canSuggest,
  onTrackChange,
  onSuggest,
}: {
  id: string
  sessionId: string | null
  track: StudyTrack
  disabled: boolean
  canSuggest: boolean
  onTrackChange: (track: StudyTrack) => void
  onSuggest: (text: string) => void
}) => {
  const t = useTranslate()
  const [choosingExercise, setChoosingExercise] = useState(false)
  const session = useChatStore((state) =>
    sessionId !== null && !Object.hasOwn(state.streaming, sessionId)
      ? state.sessionCache[sessionId]
      : undefined
  )
  const visible = useMemo(() => (session ? getVisibleMessages(session) : []), [session])
  const last = visible.at(-1)
  const hasExercise = last?.role === 'assistant' && last.studyTrack === track && isNoteReply(last)
  const canOrganize = useMemo(
    () => visible.some((m) => m.role === 'assistant' && m.studyTrack === track && isNoteReply(m)),
    [visible, track]
  )
  const followUp = hasExercise && !choosingExercise
  const prompts = followUp ? followUps : studyProfiles[track].exercises

  return (
    <section id={id} className={styles.panel} aria-label={t('studyMode')}>
      <div className={styles.top}>
        <div className={styles.tracks} role="group" aria-label={t('studyDirection')}>
          {studyTracks.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={track === value}
              disabled={disabled}
              onClick={() => {
                if (value !== track) {
                  setChoosingExercise(false)
                  onTrackChange(value)
                }
              }}
            >
              {t(studyProfiles[value].label)}
            </button>
          ))}
        </div>
        <div className={styles.tools}>
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => openNotebook({ page: 'library', track })}
          >
            <IconBookOutline16 />
            {t('notesLibrary')}
          </button>
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={!canOrganize || disabled}
            title={t(canOrganize ? 'notesOrganize' : 'notesNeedsRound')}
            onClick={() => session && openNotebook({ page: 'organize', session, track })}
          >
            {t('notesOrganize')}
          </button>
        </div>
      </div>
      {canSuggest && !disabled && (
        <div
          className={styles.prompts}
          role="group"
          aria-label={t(followUp ? 'studyFollowUps' : 'studyExercises')}
        >
          {prompts.map(([label, prompt]) => (
            <button
              key={label}
              type="button"
              title={t(prompt)}
              onClick={() => {
                onSuggest(t(prompt))
                setChoosingExercise(false)
              }}
            >
              {t(label)}
            </button>
          ))}
          {hasExercise && (
            <button
              type="button"
              className={styles.change}
              onClick={() => setChoosingExercise(!choosingExercise)}
            >
              {t(followUp ? 'studyChooseExercise' : 'studyBackToQuestion')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
