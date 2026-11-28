const until = async (read, name) => {
  const start = Date.now()
  while (Date.now() - start < 25000) {
    const value = read()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw Error(name + ' — ' + document.body.innerText.slice(0, 1200))
}
const main = () => document.querySelector('main')
const button = (text) => [...(main()?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === text && !b.disabled)
if (!window.isSecureContext || !crypto.randomUUID || !navigator.locks) throw Error('Missing secure-context APIs')
const choose = await until(() => [...(main()?.querySelectorAll('button') ?? [])].find(b =>
  b.textContent.includes('选择本地文件夹') && !b.disabled), 'Folder picker')
choose.click()
await until(() => main()?.querySelectorAll('input[type="checkbox"]:checked').length === 2, 'Word and Excel selection')
const click = async name => (await until(() => button(name), name)).click()
const field = async (label, value) => {
  const control = await until(() => [...main().querySelectorAll('label')].find(l => l.textContent.trim().startsWith(label))?.querySelector('input,textarea,select'), label)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value').set.call(control, value)
  control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles:true }))
}
await click('添加插件资料')
await click('导入配置')
await field('mcpServers 配置', JSON.stringify({mcpServers: {
  '验收资料库': {command: pluginExecutable, args: [pluginScript, '--check-env'], env: {WORKSPACE_PLUGIN_FIXTURE: 'value-for-this-session'}}
}}))
await click('导入插件')
await click('启动并连接')
if (JSON.stringify(localStorage).includes('value-for-this-session')) throw Error('Plugin environment was persisted')
await field('关键词', 'sources')
await click('运行工具')
await until(() => main().querySelector('a[href="https://example.org/delivery"]')?.textContent === '项目交付', 'MCP source link')
await field('关键词','交付日期')
await click('运行工具')
await until(() => main().querySelector('pre[tabindex]')?.innerText.includes('KM-42'), 'MCP preview')
await click('加入当前任务')
await until(() => main().querySelector('textarea') && main().innerText.includes('验收资料库 / find_minutes'), 'MCP source in task')
const input = main().querySelector('textarea')
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '汇总负责人和预算，标明资料文件名。')
input.dispatchEvent(new Event('input', { bubbles: true }))
;(await until(() => button('开始任务'), 'Start')).click()
const open = await until(() => button('打开文档'), 'Task completion')
await until(() => main().innerText.includes('周宁') && main().innerText.includes('7350'), 'Markdown preview')
open.click()
;(await until(() => button('在文件夹中查看'), 'Reveal in Finder')).click()
return 'preview and artifact actions completed'
