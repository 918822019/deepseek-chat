import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { PluginTool, Schema } from '../../services/plugins.js'
import { Button } from '../base/Button.js'
import styles from './Plugins.module.css'

const choices = (s: Schema) =>
  Array.isArray(s.enum) &&
  s.enum.every((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    ? s.enum
    : undefined
const simple = (s: Schema) =>
  s && (choices(s) || ['string', 'number', 'integer', 'boolean'].includes(String(s.type)))
const structured = (s: Schema) =>
  ['oneOf', 'anyOf', 'allOf', '$ref', 'if', 'patternProperties'].some((key) => key in s)

export function ToolArguments({
  tool,
  busy,
  run,
  cancel,
}: {
  tool: PluginTool
  busy: boolean
  run: (args: Record<string, unknown>) => void
  cancel: () => void
}) {
  const t = useTranslate()
  const schema = tool.inputSchema
  const props = Object.entries(schema.properties ?? {})
  const forceRaw =
    structured(schema) ||
    props.some(([, s]) => !simple(s) || structured(s)) ||
    (props.length === 0 && schema.additionalProperties !== false)
  const [rawMode, setRawMode] = useState(Boolean(forceRaw))
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      props
        .filter(([, s]) => s?.default != null && typeof s.default !== 'object')
        .map(([key, s]) => [key, choices(s) ? JSON.stringify(s.default) : String(s.default)])
    )
  )
  const [raw, setRaw] = useState(() =>
    JSON.stringify(
      Object.fromEntries(
        props.flatMap(([key, s]) =>
          s.default !== undefined
            ? [[key, s.default]]
            : schema.required?.includes(key)
              ? [
                  [
                    key,
                    s.type === 'object'
                      ? {}
                      : s.type === 'array'
                        ? []
                        : s.type === 'boolean'
                          ? false
                          : ['integer', 'number'].includes(String(s.type))
                            ? 0
                            : '',
                  ],
                ]
              : []
        )
      ),
      null,
      2
    )
  )
  const [error, setError] = useState<'pluginBadJson' | 'pluginFormLimit' | null>(null)
  const asObject = () =>
    Object.fromEntries(
      props
        .filter(([k]) => (values[k] ?? '') !== '')
        .map(([k, s]) => {
          const v = values[k]
          return [
            k,
            choices(s)
              ? JSON.parse(v)
              : s.type === 'boolean'
                ? v === 'true'
                : ['number', 'integer'].includes(String(s.type))
                  ? Number(v)
                  : v,
          ]
        })
    )
  const change = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }))
  return (
    <form
      className={styles.toolForm}
      onSubmit={(e) => {
        e.preventDefault()
        let args: Record<string, unknown>
        try {
          args = rawMode ? JSON.parse(raw) : asObject()
          if (!args || Array.isArray(args) || typeof args !== 'object') {
            throw new Error()
          }
        } catch {
          setError('pluginBadJson')
          return
        }
        setError(null)
        run(args)
      }}
    >
      {tool.description && <p className={styles.description}>{tool.description}</p>}
      {rawMode ? (
        <label className={styles.field}>
          {t('pluginJsonArgs')}
          <textarea
            spellCheck={false}
            disabled={busy}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value)
              setError(null)
            }}
          />
        </label>
      ) : (
        props.map(([key, s]) => {
          const enums = choices(s)
          const required = schema.required?.includes(key)
          const label = typeof s.title === 'string' ? s.title : key
          const value = values[key] ?? ''
          return (
            <label key={key} className={styles.field}>
              <span>
                {label}
                {required ? <span aria-hidden="true"> *</span> : null}
              </span>
              {enums || s.type === 'boolean' ? (
                <select
                  aria-label={label}
                  disabled={busy}
                  required={required}
                  value={value}
                  onChange={(e) => change(key, e.target.value)}
                >
                  <option value="">{t('pluginChooseValue')}</option>
                  {(enums ?? [true, false]).map((v) => (
                    <option key={JSON.stringify(v)} value={JSON.stringify(v)}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={label}
                  disabled={busy}
                  required={required}
                  value={value}
                  type={s.type === 'string' ? 'text' : 'number'}
                  step={s.type === 'integer' ? 1 : 'any'}
                  onChange={(e) => change(key, e.target.value)}
                />
              )}
              {s.description && <small>{s.description}</small>}
            </label>
          )
        })
      )}
      <div className={styles.inline}>
        {!forceRaw && (
          <button
            type="button"
            className={styles.link}
            disabled={busy}
            onClick={() => {
              if (!rawMode) {
                setRaw(JSON.stringify(asObject(), null, 2))
              } else {
                try {
                  const parsed: unknown = JSON.parse(raw)
                  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error()
                  }
                  const fields = Object.entries(parsed).map(([key, value]) => {
                    const s = props.find(([name]) => name === key)?.[1]
                    if (
                      !s ||
                      value === '' ||
                      (choices(s)
                        ? !choices(s)?.includes(value)
                        : typeof value !== (s.type === 'integer' ? 'number' : s.type))
                    ) {
                      throw new Error()
                    }
                    return [key, choices(s) ? JSON.stringify(value) : String(value)]
                  })
                  setValues(Object.fromEntries(fields))
                } catch {
                  setError('pluginFormLimit')
                  return
                }
              }
              setRawMode(!rawMode)
              setError(null)
            }}
          >
            {t(rawMode ? 'pluginFormArgs' : 'pluginJsonArgs')}
          </button>
        )}
        {rawMode && (
          <details>
            <summary>{t('pluginSchema')}</summary>
            <pre>{JSON.stringify(schema, null, 2)}</pre>
          </details>
        )}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {t(error)}
        </p>
      )}
      <div className={styles.inline}>
        <Button type="submit" size="m" disabled={busy}>
          {t(busy ? 'pluginRunning' : 'pluginRun')}
        </Button>
        {busy && (
          <Button variant="outlined" size="m" onClick={cancel}>
            {t('cancel')}
          </Button>
        )}
      </div>
    </form>
  )
}
