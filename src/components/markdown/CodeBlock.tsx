import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { IconCheckOutline16, IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { saveDownload } from '../../services/chat/history/saveArchive.js'
import { copyText } from '../../utils/clipboard.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import styles from './CodeBlock.module.css'

/** 代码块标题栏提供查看、下载和复制操作。 */
const CodeInfoRow = ({
  code,
  infostring,
  showDiagram,
  onToggleDiagram,
  wrap,
  onToggleWrap,
  collapsed,
  onToggleCollapse,
}: {
  code: string
  infostring: string
  showDiagram: boolean
  onToggleDiagram?: () => void
  wrap: boolean
  onToggleWrap?: () => void
  collapsed: boolean
  onToggleCollapse?: () => void
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(0)
  useEffect(() => {
    if (!copied) {
      return
    }
    const timer = setTimeout(() => setCopied(0), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  async function download() {
    const lang = getHighlightLang(infostring)
    const extension =
      (lang &&
        (
          {
            javascript: 'js',
            typescript: 'ts',
            python: 'py',
            bash: 'sh',
            shell: 'sh',
            markup: 'html',
            jsx: 'jsx',
            tsx: 'tsx',
            powershell: 'ps1',
            csharp: 'cs',
            cpp: 'cpp',
            ruby: 'rb',
            rust: 'rs',
            kotlin: 'kt',
            markdown: 'md',
            mermaid: 'mmd',
          } as Record<string, string>
        )[lang]) ||
      infostring.match(/^[a-z0-9]+$/i)?.[0]?.toLowerCase() ||
      'txt'
    try {
      await saveDownload(
        'code.' + extension,
        new Blob([code], { type: 'text/plain' }),
        'text/plain'
      )
    } catch {
      showToast({ key: 'uxDownloadFailed', type: 'error' })
    }
  }
  return (
    <div className={styles.container}>
      {onToggleDiagram ? (
        <div className="md-code-block-switch" role="group" aria-label={t('mermaidSwitchLabel')}>
          <button
            type="button"
            className={styles.button}
            aria-pressed={showDiagram}
            onClick={() => !showDiagram && onToggleDiagram()}
          >
            {t('mermaidDiagram')}
          </button>
          <button
            type="button"
            className={styles.button}
            aria-pressed={!showDiagram}
            onClick={() => showDiagram && onToggleDiagram()}
          >
            {t('mermaidCode')}
          </button>
        </div>
      ) : (
        <span className={styles.name} title={infostring}>{infostring || t('plainCode')}</span>
      )}
      <div className={styles.actions}>
        {onToggleWrap && (
          <button
            type="button"
            className={styles.button}
            aria-pressed={wrap}
            onClick={onToggleWrap}
          >
            {t('codeWrap')}
          </button>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            className={styles.button}
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
          >
            {t(collapsed ? 'codeExpand' : 'codeCollapse')}
          </button>
        )}
        <button
          type="button"
          className={styles.button}
          disabled={!code}
          onClick={() => void download()}
        >
          {t('uxDownload')}
        </button>
        <button
          type="button"
          className={styles.button}
          disabled={!code}
          data-copied={Boolean(copied)}
          onClick={async () => {
            if (!(await copyText(code))) {
              showToast({ key: 'copyFailed', type: 'error' })
              return
            }
            setCopied((count) => count + 1)
          }}
        >
          {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
          <span aria-live="polite">{t(copied ? 'copied' : 'copy')}</span>
        </button>
      </div>
    </div>
  )
}

/** 代码块：语言包按需加载，不支持或尚未加载的语言按纯文本显示 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const isMermaid = infostring.toLowerCase() === 'mermaid'
  const [showDiagram, setShowDiagram] = useState(true)
  const [wrap, setWrap] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const diagram = isMermaid && showDiagram
  const lines = useMemo(() => code.split('\n'), [code])
  const long = lines.length > 25
  const collapsed = long && !expanded
  const visibleCode = collapsed ? lines.slice(0, 25).join('\n') : code
  const fast = loading && code.length > 3000
  // 语言包注册在全局 Prism 上，每次渲染直接判断；加载完成后触发一次重渲染
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded || diagram) {
      return
    }
    let unmounted = false
    void loadHighlight(lang).then(
      () => {
        if (!unmounted) {
          rerender()
        }
      },
      // Keep the readable plain-text fallback if a language chunk fails.
      () => undefined
    )
    return () => {
      unmounted = true
    }
  }, [lang, loaded, diagram, rerender])
  const renderedHtml = useMemo(() => {
    return lang !== null && loaded && !fast && !diagram
      ? { __html: Prism.highlight(visibleCode, Prism.languages[lang], lang) }
      : undefined
  }, [visibleCode, lang, loaded, fast, diagram])
  return (
    <div className="md-code-block">
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          showDiagram={showDiagram}
          wrap={wrap}
          collapsed={collapsed}
          onToggleWrap={diagram ? undefined : () => setWrap((value) => !value)}
          onToggleCollapse={long && !diagram ? () => setExpanded((value) => !value) : undefined}
          onToggleDiagram={isMermaid ? () => setShowDiagram((show) => !show) : undefined}
        />
      </div>
      {diagram ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : renderedHtml ? (
        <pre className={wrap ? styles.wrap : undefined} dangerouslySetInnerHTML={renderedHtml} />
      ) : (
        <pre className={wrap ? styles.wrap : undefined}>{visibleCode}</pre>
      )}
    </div>
  )
})
