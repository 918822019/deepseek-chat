const labels = {
  'bank-answer': '题库作答',
  study: '学习问答',
  exercise: '专项出题',
  dialogue: '面试模拟',
  attempt: '作答与批改',
  'dialogue-reply': '面试作答',
  hint: '提示',
  explain: '解析',
  review: '复盘',
  'mock-exam': '出卷',
  'mock-grade': '模考作答',
}
const time = (s) => typeof s === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)
const words = (s) => typeof s === 'string'
const validScore = (s) =>
  s === null ||
  (s &&
    Number.isFinite(s.earned) &&
    Number.isFinite(s.total) &&
    s.total > 0 &&
    s.earned >= 0 &&
    s.earned <= s.total)

export function validReport(value) {
  if (!value || typeof value.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.day)) {
    return false
  }
  const date = new Date(value.day + 'T00:00:00Z')
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().startsWith(value.day + 'T') &&
    Array.isArray(value.entries) &&
    value.entries.length > 0 &&
    value.entries.every(
      (entry) =>
        entry &&
        ['practice', 'paper'].includes(entry.kind) &&
        words(entry.title) &&
        words(entry.question) &&
        time(entry.time) &&
        validScore(entry.score) &&
        (entry.kind === 'paper' || entry.score === null) &&
        Array.isArray(entry.turns) &&
        entry.turns.length > 0 &&
        entry.turns.every(
          (turn) =>
            turn &&
            time(turn.time) &&
            typeof turn.action === 'string' &&
            Object.hasOwn(labels, turn.action) &&
            words(turn.learner) &&
            words(turn.tutor)
        )
    )
  )
}

const escapeText = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )

export const reportPath = '/deepseek-history/v1/reports'
const logout = `<form class="logout" method="post" action="${reportPath}/logout"><button type="submit">退出登录</button></form>`

export function page(title, content) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f4;color:#20352e;font:16px/1.7 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:50rem;margin:0 auto;padding:clamp(18px,5vw,54px) clamp(16px,4vw,36px)}
header{border-bottom:2px solid #28644e;padding-bottom:17px}h1{margin:4px 0 8px;font:650 clamp(25px,5vw,40px)/1.22 Georgia,"Songti SC",serif}
h2{font-size:20px;margin:26px 0 9px}h3{font-size:17px;line-height:1.5;margin:4px 0 8px}
article,.login{border:1px solid #d2dbd5;border-radius:12px;background:white;padding:clamp(12px,3vw,24px);margin:10px 0}
p{margin:6px 0}.text{white-space:pre-wrap;overflow-wrap:anywhere}.meta,time{color:#50655b;font-size:14px}
.score{font-size:19px;font-weight:650;color:#225d46}.turn{border-top:1px solid #dce3de;padding-top:10px;margin-top:12px}
details{margin-top:10px}summary{cursor:pointer;color:#275d49}label{display:block;font-weight:600}input{width:100%;padding:10px;margin:6px 0 12px;border:1px solid #819387;border-radius:6px;font:inherit}
button{font:inherit;cursor:pointer;border:1px solid #315f4b;border-radius:7px;background:#315f4b;color:white;padding:6px 14px}
code{overflow-wrap:anywhere;user-select:all}.login{max-width:30rem}.logout{margin-top:24px}.logout button{background:transparent;color:#315f4b}
.error{color:#96392b}a{color:#245a45}@media print{body{background:white}main{padding:0}.logout{display:none}h2,h3{break-after:avoid}}
</style></head><body><main>${content}</main></body></html>`
}

export function loginPage(failed = false) {
  return page(
    '登录查看考公日报',
    `<header><h1>登录查看考公日报</h1></header>
    <form class="login" method="post"><label for="key">你的个人密钥</label>
    <p class="meta">使用分配给你自己的个人密钥登录。</p>
    <input id="key" name="key" type="password" autocomplete="current-password" required maxlength="100">
    ${failed ? '<p class="error" role="alert">密钥无效，请重新输入。</p>' : ''}
    <button type="submit">登录</button></form>`
  )
}

export function accountPage(id) {
  return page(
    '我的日报收件编号',
    `<header><h1>我的日报收件编号</h1></header>
    <article><p>把下面的编号发给学习者。对方生成日报时填写这个编号，你就可以登录查看。</p>
    <p><code>${escapeText(id)}</code></p></article>${logout}`
  )
}

export function unavailablePage() {
  return page(
    '无法查看日报',
    `<header><h1>无法查看日报</h1></header>
    <p>请确认链接完整，并使用学习者指定的收件账号登录。</p>${logout}`
  )
}

function renderEntry(entry) {
  const paper = entry.kind === 'paper'
  const grade = entry.score
    ? `AI 批改　${entry.score.earned} / ${entry.score.total} 分`
    : '尚无已确认分数'
  const turns = entry.turns
    .map(
      (turn) => `<section class="turn">
    <p class="meta"><time>${turn.time}</time>　${labels[turn.action]}</p>
    ${turn.learner ? `<p class="text"><b>学习者</b>　${escapeText(turn.learner)}</p>` : ''}
    ${turn.tutor ? `<p class="text"><b>${turn.action === 'bank-answer' ? '参考解析' : '教练'}</b>　${escapeText(turn.tutor)}</p>` : ''}
  </section>`
    )
    .join('')
  const question = `<p class="text">${escapeText(entry.question)}</p>`
  return `<article>${paper ? `<h3>${escapeText(entry.title)}</h3><p class="score">${grade}</p>` : ''}
    ${paper ? `<details><summary>查看试卷题目</summary>${question}</details>` : question}
    <details><summary>查看学习过程（${entry.turns.length} 轮）</summary>${turns}</details></article>`
}

export function renderReport(report, signedIn = false) {
  const papers = report.entries.filter((entry) => entry.kind === 'paper')
  const practice = report.entries.filter((entry) => entry.kind === 'practice')
  return page(
    report.day + ' 考公学习日报',
    `<header><time>${escapeText(report.day)}</time>
    <h1>考公学习日报</h1><p>专项学习 ${practice.length} 项　·　模拟卷 ${papers.length} 套</p></header>
    ${papers.length ? '<h2>模拟卷与成绩</h2>' + papers.map(renderEntry).join('') : ''}
    ${practice.length ? '<h2>当天学了什么</h2>' + practice.map(renderEntry).join('') : ''}
    ${signedIn ? logout : ''}`
  )
}
