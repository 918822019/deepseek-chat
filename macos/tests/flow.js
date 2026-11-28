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
const active = () => main()?.querySelector('dialog[open]') ?? main()
const button = (text) => [...(active()?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === text && !b.disabled)
if (!window.isSecureContext || !crypto.randomUUID || !navigator.locks) throw Error('Missing secure-context APIs')
const choose = await until(() => [...(main()?.querySelectorAll('button') ?? [])].find(b =>
  b.textContent.includes('选择本地文件夹') && !b.disabled), 'Folder picker')
choose.click()
await until(() => main()?.querySelectorAll('input[type="checkbox"]:checked').length === 2, 'Word and Excel selection')
const click = async name => (await until(() => button(name), name)).click()
const field = async (label, value) => {
  const control = await until(() => [...active().querySelectorAll('label')].find(l => l.textContent.trim().startsWith(label))?.control, label)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value').set.call(control, value)
  control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles:true }))
}
const goal = '汇总负责人和预算，标明资料文件名。'
await field('任务目标', goal)
const addSources = await until(() => button('添加插件资料'), 'Add plugin sources')
addSources.focus()
addSources.click()
await until(() => main().querySelector('dialog[open]'), 'Task plugin picker')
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
active().querySelector('input[aria-label="选择第 1 条「项目交付」"]').click()
await click('加入所选（1）')
await until(() => !main().querySelector('dialog[open]') &&
  main().querySelector('button[aria-label="预览资料「项目交付」"]'), 'Selected source in task')
if (main().querySelector('#task-objective').value !== goal) throw Error('Task draft changed in picker')
if (document.activeElement !== addSources) throw Error('Focus did not return to the task')
;(await until(() => button('开始任务'), 'Start')).click()
const open = await until(() => button('打开文档'), 'Task completion')
await until(() => main().innerText.includes('周宁') && main().innerText.includes('7350'), 'Markdown preview')
await until(() => main().querySelector('a[href="https://example.org/delivery"]'), 'Selected link in document')
main().querySelector('button[aria-label="预览资料「项目交付」"]').click()
await until(() => active()?.innerText.includes('KM-42'), 'Saved source preview in task history')
active().querySelector('summary').click()
await until(() => active().querySelector('pre')?.innerText.includes('record-42'), 'Original entry with extra metadata')
active().querySelector('button[aria-label="关闭"]').click()
await until(() => !main().querySelector('dialog[open]'), 'Return from source preview')
open.click()
;(await until(() => button('在文件夹中查看'), 'Reveal in Finder')).click()
return 'preview and artifact actions completed'
