import { useId } from 'react'
import type { ReportEntry } from '../../../proxy/history/report-page.mjs'
import { useTranslate } from '../../i18n/index.js'
import styles from './DailyReportDialog.module.css'

export function ReportRecord({
  entry,
  selection,
}: {
  entry: ReportEntry
  selection?: { checked: boolean; disabled: boolean; onChange: () => void }
}) {
  const t = useTranslate()
  const id = useId()
  const title =
    entry.title || entry.question.split(/\r?\n/).find((line) => line.trim()) || t('reportPractice')
  return (
    <div className={styles.record}>
      {selection && <input type="checkbox" aria-labelledby={id} {...selection} />}
      <details>
        <summary id={id}>
          <time>{entry.time}</time> {title.length > 72 ? title.slice(0, 72) + '…' : title}
          {entry.kind === 'paper' && (
            <strong>{entry.score ? t('reportScore', entry.score) : t('reportUngraded')}</strong>
          )}
        </summary>
        <p>{entry.question}</p>
        {entry.turns.map((turn, index) => (
          <div className={styles.turn} key={index}>
            <time>{turn.time}</time>
            {turn.learner && (
              <p>
                <b>{t('reportLearner')}</b>　{turn.learner}
              </p>
            )}
            {turn.tutor && (
              <p>
                <b>{t(turn.action === 'bank-answer' ? 'examCoachSource' : 'reportTutor')}</b>　
                {turn.tutor}
              </p>
            )}
          </div>
        ))}
      </details>
    </div>
  )
}
