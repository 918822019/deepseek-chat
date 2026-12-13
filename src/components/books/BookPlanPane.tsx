import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { generateBookStudyPlan, useBookLibraryStore } from '../../services/books/index.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconTrashOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { ensureModelConnection } from '../settings/settingsDialogState.js'
import { BookIcon } from './BookIcon.js'
import type { StudyPaneProps } from './BookStudyStageView.js'
import styles from './BookStudy.module.css'

type Props = Pick<StudyPaneProps, 'book' | 'jump'> & { completed: number; visible: boolean }

export function BookPlanPane({ book, jump, completed, visible }: Props) {
  const t = useTranslate()
  const plan = book.studyPlan
  const [editing, setEditing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [days, setDays] = useState(String(plan?.totalDays ?? 14))
  const [goal, setGoal] = useState(plan?.goal ?? '')
  const [generating, setGenerating] = useState(false)
  const active = useRef<AbortController>()
  useEffect(() => () => active.current?.abort(), [])
  const totalDays = Number(days)
  const valid = Number.isInteger(totalDays) && totalDays >= 1 && totalDays <= 90
  const generate = async () => {
    if (active.current || !valid || !ensureModelConnection()) {return}
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setGenerating(true)
    try {
      const result = await generateBookStudyPlan({ book, totalDays, goal: goal.trim(), signal })
      signal.throwIfAborted()
      const saved = await useBookLibraryStore.getState().saveStudyPlan(book.id, result)
      setGoal(saved.goal)
      setEditing(false)
      showToast({ key: 'bookPlanSaved' })
    } catch (error) {
      if (!signal.aborted) {
        showToast({ key: 'bookGenerateFailed', params: { reason: error instanceof Error ? error.message : t('replyInterrupted') }, type: 'error' })
      }
    } finally {
      active.current = undefined
      setGenerating(false)
    }
  }
  if (!plan || editing) {
    return <div className={styles.feed} hidden={!visible}>
      <form className={styles.studyCard} onSubmit={event => { event.preventDefault(); void generate() }}>
        <div className={styles.sectionHead}>
          <strong><BookIcon name="plan" />{t('bookPlanTitle')}</strong>
          {plan && <Button size="s" variant="outlined" disabled={generating} onClick={() => setEditing(false)}>{t('cancel')}</Button>}
        </div>
        <label className={styles.formField}>
          {t('bookDuration')}
          <input type="number" className={styles.field} min={1} max={90} step={1} required value={days}
            disabled={generating} onChange={event => setDays(event.target.value)} />
        </label>
        <div className={styles.chips}>
          {[7, 14, 30].map(n => <button key={n} type="button" aria-pressed={totalDays === n} disabled={generating}
            onClick={() => setDays(String(n))}>{t('bookDays', { count: n })}</button>)}
        </div>
        <label className={styles.formField}>
          {t('bookGoal')}
          <input className={styles.field} value={goal} placeholder={t('bookGoalHint')} disabled={generating}
            onChange={event => setGoal(event.target.value)} />
        </label>
        {generating ? <Button block size="m" variant="outlined" onClick={() => active.current?.abort()}>
          <span className={styles.spinner} />{t('bookCancelGeneration')}
        </Button> : <Button block type="submit" size="m" disabled={!valid}>
          <BookIcon name="spark" />{t('bookGeneratePlan')}
        </Button>}
      </form>
    </div>
  }

  const total = plan.items.length
  const percent = total ? Math.round(100 * completed / total) : 0
  const writeError = () => showToast({ key: 'bookWriteError', type: 'error' })
  const library = useBookLibraryStore.getState()
  return <div className={styles.feed} hidden={!visible}>
    <div className={styles.sectionHead}>
      <strong>{t('bookPlanProgress', { completed, total, percent })}</strong>
      <div className={styles.actions}>
        <Button variant="outlined" size="s" onClick={() => {
          setGoal(plan.goal)
          setDays(String(plan.totalDays))
          setEditing(true)
        }}>{t('bookRegenerate')}</Button>
        <IconButton tooltip={t('bookClearPlan')} icon={<IconTrashOutline16 />} onClick={() => setConfirmClear(true)} />
      </div>
    </div>
    {confirmClear && <Modal title={t('bookClearPlan')} onClose={() => setConfirmClear(false)}
      footer={<>
        <Button variant="outlined" onClick={() => setConfirmClear(false)}>{t('cancel')}</Button>
        <Button variant="danger" onClick={() => {
          setConfirmClear(false)
          void library.clearStudyPlan(book.id).catch(writeError)
        }}>{t('bookClearPlan')}</Button>
      </>}>{t('bookConfirmClearPlan')}</Modal>}
    <div className={styles.track}><div style={{ width: percent + '%' }} /></div>
    {plan.goal && <p className={styles.goal}>{plan.goal}</p>}
    {plan.items.map(item =>
      <article className={styles.studyCard} key={item.id} data-complete={item.completed}>
        <div className={styles.sectionHead}>
          <span className={styles.badge} data-tone={item.completed ? 'mastered' : 'new'}>{t('bookDay', { day: item.day })}</span>
          <span className={styles.badge}>p.{item.startPage}{item.endPage !== item.startPage && '–' + item.endPage}</span>
        </div>
        <label className={styles.task}>
          <input type="checkbox" checked={item.completed}
            onChange={() => void library.togglePlanItem(book.id, item.id).catch(writeError)} />
          <strong>{item.title}</strong>
        </label>
        <p>{item.focus}</p>
        <Button size="s" variant="outlined" onClick={() => jump(item.startPage)}>{t('bookJumpRead')}<BookIcon name="next" size={14} /></Button>
      </article>)}
  </div>
}
