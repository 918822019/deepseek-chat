import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

const source = new URL('../../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(source) &&
      specifier.startsWith('.') &&
      specifier.endsWith('.js')
    ) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(candidate)) {
        return nextResolve(candidate.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const { deriveSessionTopic, refreshSessionTopic } =
  await import('../../src/services/chat/sessionTitle.ts')
const { toSessionSummary } = await import('../../src/services/chat/types.ts')

const question = (id, content, extra) => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: 1,
  ...extra,
})
const chat = (messages, extra) => ({
  id: 'chat',
  title: '',
  createdAt: 1,
  updatedAt: 2,
  messages,
  ...extra,
})

const topic = 'Excel 导入 Power BI Desktop 的步骤'
const first = question('first', '你好！')
const second = question('second', '\n   ## Excel 导入 Power BI Desktop 的步骤\n\n请列出菜单路径。')
assert.equal(deriveSessionTopic(chat([first, second])), topic)
assert.equal(deriveSessionTopic(chat([question('greeting', '你好，' + topic)])), topic)
assert.equal(deriveSessionTopic(chat([first])), '你好！')
assert.equal(
  deriveSessionTopic(chat([question('attachment', '', { files: [{ name: '预算.xlsx' }] })])),
  '预算.xlsx'
)
assert.equal(deriveSessionTopic(chat([])), '')

assert.equal(
  deriveSessionTopic(
    chat([
      question(
        'source-question',
        '先查官方文档，说明如何在 Power BI Desktop 使用本地 Excel 工作簿（.xlsx）作为数据源。然后给出链接。'
      ),
    ])
  ),
  '在 Power BI Desktop 使用本地 Excel 工作簿作为数据源'
)
assert.equal(
  deriveSessionTopic(
    chat([
      question(
        'english-question',
        'Look up the docs, then explain how to import Excel in Power BI Desktop. Include the links.'
      ),
    ])
  ),
  'import Excel in Power BI Desktop'
)

const selected = chat([question('old', '旧问题'), question('current', topic)], {
  rootMessageId: 'current',
})
assert.equal(deriveSessionTopic(selected), topic)
const summary = toSessionSummary(refreshSessionTopic(selected))
assert.equal(summary.topicTitle, topic)
assert.equal(summary.title, '')
assert.equal(summary.updatedAt, 2)

const long = deriveSessionTopic(chat([question('emoji', '📊'.repeat(60))]))
assert.equal(long, '📊'.repeat(41) + '…')
const renamed = chat([second], { title: '我手动改的标题' })
assert.equal(refreshSessionTopic(renamed), renamed)
const serverTitle = { ...renamed, title: 'DeepSeek 返回的对话标题' }
assert.equal(refreshSessionTopic(serverTitle), serverTitle)
console.log(
  'PASS local titles for old records, attached files, greetings, selected branches, and named chats'
)
