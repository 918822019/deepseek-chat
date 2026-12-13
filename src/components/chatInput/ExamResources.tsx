import { useRef, useState } from 'react'
import { clearOverlayStage, setDrillStageTab, useStageStore } from '../../app/stage.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { StudyCommand } from '../../services/chat/study.js'
import { civilGuides, guideSource } from '../../services/civilService/guides.js'
import { examMcp, examMcpConfig, type ExamMcp } from '../../services/civilService/mcp.js'
import { getDesktopBridge, isMacDesktop } from '../../services/desktopBridge.js'
import { savePlugin, selectPlugin, usePlugins } from '../../services/plugins.js'
import { goToPlugins } from '../../services/tasks/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconDataOutline16, IconMenuOutline20 } from '../base/icons.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { DailyReportDialog } from './DailyReportDialog.js'
import { ExamPapers } from './ExamPapers.js'
import { ExamPractice } from './ExamPractice.js'
import styles from './ExamResources.module.css'

const sections = { practice: 'examPractice', papers: 'examPapers', tools: 'examTools' } as const
const guideLabels = {
  xingce: 'examXingceGuide',
  shenlun: 'examEssayGuide',
  mianshi: 'studyInterview',
  review: 'studyReview',
} as const

export function ExamStageView({
  canSend,
  onSend,
  onBack,
}: {
  canSend: boolean
  onSend: (command: StudyCommand) => boolean
  onBack: () => void
}) {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const page = useStageStore((s) => s.drillTab)
  const [reportOpen, setReportOpen] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)

  const send = (command: StudyCommand) => {
    if (!onSend(command)) {
      return false
    }
    onBack()
    return true
  }

  return (
    <section className={styles.stage} aria-label={t('examResources')}>
      <header className={styles.stageHeader}>
        <div className={styles.stageLeft}>
          {isMobile ? (
            <IconButton
              icon={<IconMenuOutline20 />}
              size="m"
              aria-label={t('expandSiderbarButton')}
              onClick={openMobileSider}
            />
          ) : null}
          <button type="button" className={styles.backBtn} onClick={onBack}>
            <TaskIcon name="back" size={14} />
            <span>{t('backLabel')}</span>
          </button>
        </div>
        <nav className={styles.stageTabs} aria-label={t('examResources')}>
          {(Object.keys(sections) as (keyof typeof sections)[]).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={page === key}
              onClick={() => {
                if (key !== page) {
                  setDrillStageTab(key)
                  scroll.current?.scrollTo(0, 0)
                }
              }}
            >
              {t(sections[key])}
            </button>
          ))}
        </nav>
        <div className={styles.stageRight}>
          <Button size="s" variant="outlined" onClick={() => setReportOpen(true)}>
            <span aria-hidden="true"><IconDataOutline16 /></span>
            {t('examDailyReportBtn')}
          </Button>
        </div>
      </header>

      <div ref={scroll} className={styles.stageScroll}>
        <div className={styles.stageInner}>
          <section hidden={page !== 'practice'}>
            <ExamPractice canSend={canSend} onSend={send} />
          </section>
          {page === 'papers' && (
            <div className={styles.bankBox}>
              <ExamPapers />
            </div>
          )}
          {page === 'tools' && (
            <div className={styles.bankBox}>
              {(Object.keys(civilGuides) as (keyof typeof civilGuides)[]).map((key) => (
                <details key={key} className={styles.guide}>
                  <summary>{t(guideLabels[key])}</summary>
                  <p>{civilGuides[key]}</p>
                  {(key === 'shenlun' || key === 'mianshi') && (
                    <Button
                      size="s"
                      variant="outlined"
                      disabled={!canSend}
                      onClick={() =>
                        send({
                          track: 'civil-service',
                          action: key === 'shenlun' ? 'exercise' : 'dialogue',
                          text: t(key === 'shenlun' ? 'studySummaryPrompt' : 'studyInterviewPrompt'),
                        })
                      }
                    >
                      {t(key === 'shenlun' ? 'examTryEssay' : 'examTryInterview')}
                    </Button>
                  )}
                </details>
              ))}
              <details className={styles.guide}>
                <summary>{t('examMcpTitle')}</summary>
                <ExamPlugins onClose={onBack} canSend={canSend} onSend={send} />
              </details>
              <details className={styles.guide}>
                <summary>{t('examMethodReferences')}</summary>
                <p className={styles.source}>
                  <a href={guideSource} target="_blank" rel="noreferrer">
                    {t('examGuideSource')}
                  </a>
                </p>
              </details>
            </div>
          )}
        </div>
      </div>

      {reportOpen && <DailyReportDialog onClose={() => setReportOpen(false)} />}
    </section>
  )
}

function ExamPlugins({
  onClose,
  canSend,
  onSend,
}: {
  onClose: () => void
  canSend: boolean
  onSend: (command: StudyCommand) => boolean
}) {
  const t = useTranslate()
  const [preset, setPreset] = useState<ExamMcp>('essay')
  const [directory, setDirectory] = useState('')
  const [table, setTable] = useState('')
  const [python, setPython] = useState(isMacDesktop() ? 'python3' : 'python')
  const [invalid, setInvalid] = useState(false)
  const item = examMcp[preset]
  const installed = usePlugins((s) => s.configs.find((config) => config.name === item.name))
  const result = usePlugins((s) => installed && s.live[installed.id]?.result)
  function open(id: string) {
    selectPlugin(id)
    clearOverlayStage()
    onClose()
    goToPlugins()
  }
  return (
    <>
      <label className={styles.field}>
        {t('examMcpChoose')}
        <select
          aria-label={t('examMcpChoose')}
          value={preset}
          onChange={(event) => {
            setPreset(event.target.value as ExamMcp)
            setDirectory('')
            setInvalid(false)
          }}
        >
          <option value="essay">{t('examMcpEssay')}</option>
          <option value="jobs">{t('examMcpJobs')}</option>
        </select>
      </label>
      <p>{t(preset === 'essay' ? 'examMcpEssayHint' : 'examMcpJobsHint')}</p>
      {preset === 'jobs' && (
        <p>
          <a
            href="https://shanghai.chinatax.gov.cn/xxgk/rsxx/202610/t481763.html"
            target="_blank"
            rel="noreferrer"
          >
            {t('examOfficialNotice')}
          </a>
        </p>
      )}
      <p>
        <a href={item.repo + '/tree/' + item.revision} target="_blank" rel="noreferrer">
          {t('examMcpSource')}
        </a>
        {' · '}
        <a href={item.repo + '/archive/' + item.revision + '.zip'} target="_blank" rel="noreferrer">
          {t('examMcpZip')}
        </a>
      </p>
      {!getDesktopBridge() ? (
        <p>{t('examMcpDesktop')}</p>
      ) : installed ? (
        <div className={styles.actions}>
          <Button size="m" onClick={() => open(installed.id)}>
            {t('examMcpOpen')}
          </Button>
          {result && (
            <Button
              size="m"
              variant="outlined"
              disabled={!canSend}
              onClick={() =>
                onSend({
                  track: 'civil-service',
                  action: 'review',
                  text:
                    t('examMcpReview', { tool: result.plugin + ' / ' + result.tool }) +
                    '\n\n' +
                    result.text,
                })
              }
            >
              {t('examMcpUse')}
            </Button>
          )}
        </div>
      ) : (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault()
            try {
              const config = examMcpConfig(preset, directory, python, table)
              savePlugin(config, '')
              open(config.id)
            } catch {
              setInvalid(true)
            }
          }}
        >
          <label className={styles.field}>
            {t('examMcpFolder')}
            <input
              value={directory}
              required
              onChange={(event) => {
                setDirectory(event.target.value)
                setInvalid(false)
              }}
            />
          </label>
          <label className={styles.field}>
            {t('examMcpPython')}
            <input value={python} required onChange={(event) => setPython(event.target.value)} />
          </label>
          {preset === 'jobs' && (
            <label className={styles.field}>
              {t('examMcpTable')}
              <input
                value={table}
                onChange={(event) => {
                  setTable(event.target.value)
                  setInvalid(false)
                }}
              />
            </label>
          )}
          {invalid && <p role="alert">{t('examMcpPathError')}</p>}
          <Button size="m" type="submit">
            {t('examMcpAdd')}
          </Button>
        </form>
      )}
    </>
  )
}
