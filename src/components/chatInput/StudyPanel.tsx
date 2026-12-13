import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { openDrillStage } from '../../app/stage.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  studyPhase,
  studyProfiles,
  studyTracks,
  type StudyCommand,
  type StudyPhase,
  type StudyShortcut,
  type StudyTrack,
} from '../../services/chat/study.js'
import { isNoteReply } from '../../services/notebook/organize.js'
import { IconBookOutline16 } from '../base/icons.js'
import { openNotebook } from '../notebook/notebookState.js'
import { DailyReportDialog } from './DailyReportDialog.js'
import styles from './StudyPanel.module.css'

type Shortcut = [TranslationKey, TranslationKey, StudyShortcut?]

const hint: Shortcut = ['studyHint', 'studyHintPrompt', 'hint']
const followUps: Record<Exclude<StudyPhase, 'start'>, Shortcut[]> = {
  guided: [['studyRecall', 'studyRecallPrompt', 'exercise']],
  question: [hint, ['studyExplain', 'studyExplainPrompt', 'explain']],
  mock: [hint],
  dialogue: [hint, ['studyDebrief', 'studyDebriefPrompt', 'explain']],
  feedback: [
    ['studySimilar', 'studySimilarPrompt', 'exercise'],
    ['studyReview', 'studyReviewPrompt', 'review'],
  ],
}
const phaseLabels: Record<StudyPhase, TranslationKey> = {
  start: 'studyStartStatus',
  guided: 'studyGuidedStatus',
  question: 'studyQuestionStatus',
  mock: 'studyMockStatus',
  dialogue: 'studyDialogueStatus',
  feedback: 'studyFeedbackStatus',
}

export const StudyPanel = ({
  id,
  sessionId,
  track,
  disabled,
  streaming,
  shortcutDisabled,
  hasHomeDraft,
  canUseDraft,
  onTrackChange,
  onSend,
}: {
  id: string
  sessionId: string | null
  track: StudyTrack
  disabled: boolean
  streaming: boolean
  shortcutDisabled: boolean
  hasHomeDraft: boolean
  canUseDraft: boolean
  onTrackChange: (track: StudyTrack) => void
  onSend: (command: StudyCommand) => boolean
}) => {
  const t = useTranslate()
  const [choosingExercise, setChoosingExercise] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const session = useChatStore((state) =>
    sessionId !== null && !Object.hasOwn(state.streaming, sessionId)
      ? state.sessionCache[sessionId]
      : undefined
  )
  const visible = useMemo(() => (session ? getVisibleMessages(session) : []), [session])
  const phase = studyPhase(visible, track)
  const starters = studyProfiles[track].exercises
  const canOrganize = useMemo(
    () => visible.some((m) => m.role === 'assistant' && m.studyTrack === track && isNoteReply(m)),
    [visible, track]
  )
  const showStarters = phase === 'start' || choosingExercise
  const prompts = showStarters ? starters : followUps[phase]
  const inSession = sessionId !== null
  const useDraft = showStarters && (track === 'general' || canUseDraft)
  const status = streaming
    ? 'studyGenerating'
    : showStarters && track === 'general'
      ? 'studyGeneralStart'
      : showStarters
        ? 'studyStartStatus'
        : phaseLabels[phase]

  const promptChips =
    !streaming && (useDraft || prompts.length > 0 || starters.length > 0) ? (
      <div
        className={styles.prompts}
        role="group"
        aria-label={t(showStarters ? 'studyExercises' : 'studyFollowUps')}
      >
        {prompts.map(([label, prompt, action = 'exercise']) => (
          <button
            key={label}
            type="button"
            disabled={disabled || shortcutDisabled}
            title={t(hasHomeDraft ? 'studySendDraftFirst' : prompt)}
            onClick={() => {
              if (onSend({ track, action, text: t(prompt) })) {
                setChoosingExercise(false)
              }
            }}
          >
            {t(label)}
          </button>
        ))}
        {useDraft && (
          <button
            type="button"
            className={styles.practiceFromDraft}
            disabled={!canUseDraft}
            onClick={() => {
              if (onSend({ track, action: 'exercise' })) {
                setChoosingExercise(false)
              }
            }}
          >
            {t('studyPracticeFromDraft')}
          </button>
        )}
        {phase !== 'start' && starters.length > 0 && (
          <button
            type="button"
            className={styles.change}
            disabled={disabled}
            onClick={() => setChoosingExercise(!choosingExercise)}
          >
            {t(showStarters ? 'studyBackToQuestion' : 'studyChooseExercise')}
          </button>
        )}
      </div>
    ) : null

  if (inSession) {
    return (
      <section id={id} className={clsx(styles.panel, styles.compact)} aria-label={t('studyMode')}>
        <div className={styles.compactRow}>
          {promptChips ?? (
            <span className={styles.compactStatus} role="status">
              {t(status)}
            </span>
          )}
          <div className={styles.compactTools}>
            {track === 'civil-service' && (
              <button type="button" onClick={() => openDrillStage(sessionId)}>
                {t('examOpenPractice')}
              </button>
            )}
            <button type="button" onClick={() => openNotebook({ page: 'library', track })}>
              <IconBookOutline16 />
              {t('notesLibrary')}
            </button>
          </div>
        </div>
      </section>
    )
  }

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
          {track === 'civil-service' && (
            <button type="button" onClick={() => openDrillStage(sessionId)}>
              {t('examOpenPractice')}
            </button>
          )}
          {track === 'civil-service' && (
            <button
              type="button"
              aria-haspopup="dialog"
              disabled={disabled}
              onClick={() => setReportOpen(true)}
            >
              {t('reportTitle')}
            </button>
          )}
          <button
            type="button"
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
      {reportOpen && track === 'civil-service' && (
        <DailyReportDialog onClose={() => setReportOpen(false)} />
      )}
      <p className={styles.status} role="status">
        {t(status)}
      </p>
      {promptChips}
    </section>
  )
}
