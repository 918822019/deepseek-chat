import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  paperIndex,
  latestPapers,
  paperSite,
  paperSubjects,
  paperQuery,
  type Paper,
  type PaperSubject,
  type PaperIndex,
} from '../../services/civilService/papers.js'
import { Button } from '../base/Button.js'
import styles from './ExamResources.module.css'

export function ExamPapers() {
  const t = useTranslate()
  const [index, setIndex] = useState<PaperIndex>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [region, setRegion] = useState('国考')
  const [subject, setSubject] = useState<PaperSubject>('行测')
  useEffect(() => {
    let active = true
    void paperIndex().then(
      (v) => {
        if (active) {
          setIndex(v)
        }
      },
      () => {
        if (active) {
          setFailed(true)
        }
      }
    )
    return () => {
      active = false
    }
  }, [attempt])
  if (!index) {
    return failed ? (
      <>
        <p role="alert">{t('examPapersFailed')}</p>
        <Button
          size="m"
          onClick={() => {
            setFailed(false)
            setAttempt(attempt + 1)
          }}
        >
          {t('examRetry')}
        </Button>{' '}
        <a href={paperSite} target="_blank" rel="noreferrer">
          {t('examViewSource')}
        </a>
      </>
    ) : (
      <p role="status">{t('examLoading')}</p>
    )
  }
  return (
    <>
      <div className={styles.filters}>
        <label className={styles.field}>
          {t('examRegion')}
          <select
            aria-label={t('examRegion')}
            value={region}
            onChange={(event) => setRegion(event.target.value)}
          >
            {Object.keys(index.groups).map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          {t('examSubject')}
          <select
            aria-label={t('examSubject')}
            value={subject}
            onChange={(event) => setSubject(event.target.value as PaperSubject)}
          >
            {paperSubjects.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <PaperList key={region + subject} region={region} subject={subject} index={index} />
    </>
  )
}

function PaperList({
  index,
  region,
  subject,
}: {
  index: PaperIndex
  region: string
  subject: PaperSubject
}) {
  const t = useTranslate()
  const [live, setLive] = useState<Paper[]>()
  const [request, setRequest] = useState(0)
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(12)
  useEffect(() => {
    if (!request) {
      return
    }
    const controller = new AbortController()
    let active = true
    const deadline = setTimeout(() => controller.abort(), 18000)
    void latestPapers(subject, region, controller.signal)
      .then(
        (rows) => {
          if (active) {
            setLive(rows)
            setState('idle')
          }
        },
        () => {
          if (active) {
            setState('failed')
          }
        }
      )
      .finally(() => clearTimeout(deadline))
    return () => {
      active = false
      clearTimeout(deadline)
      controller.abort()
    }
  }, [request, region, subject])
  const rows = (live ?? index.groups[region][subject]).filter(([, title]) =>
    title.includes(filter.trim())
  )
  const original = paperSite + '/paper?' + paperQuery(subject, region)
  return (
    <>
      <label className={styles.field}>
        {t('examFilter')}
        <input
          type="search"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value)
            setLimit(12)
          }}
          placeholder={t('examFilterHint')}
        />
      </label>
      <div className={styles.actions}>
        {index.canRefresh && (
          <Button
            size="s"
            variant="outlined"
            disabled={state === 'loading'}
            onClick={() => {
              setState('loading')
              setRequest(request + 1)
            }}
          >
            {t(state === 'loading' ? 'examLoading' : 'examRefresh')}
          </Button>
        )}
        <a href={original} target="_blank" rel="noreferrer">
          {t('examViewSource')}
        </a>
      </div>
      {state === 'failed' && <p role="status">{t('examRefreshFailed')}</p>}
      <p className={styles.source} role="status">
        {t(live !== undefined ? 'examLiveCount' : 'examSnapshotCount', {
          count: rows.length,
          date: index.asOf,
        })}
      </p>
      <ul className={styles.papers}>
        {rows.slice(0, limit).map(([id, title, source]) => (
          <li key={id}>
            <a href={paperSite + '/paper/' + id} target="_blank" rel="noreferrer">
              {title}
            </a>
            {source && <small>{source}</small>}
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <Button size="s" variant="outlined" onClick={() => setLimit(limit + 24)}>
          {t('examMore')}
        </Button>
      )}
    </>
  )
}
