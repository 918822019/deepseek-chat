"""Run after pnpm build with Python Playwright and Chrome installed.

CHROME_PATH selects a Chromium executable. EXAM_SCREENSHOTS optionally saves previews.
"""
import os
import socket
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
out = os.environ.get('EXAM_SCREENSHOTS')


def button(scope, name):
    return scope.get_by_role('button', name=name, exact=True)


def check_view(browser, origin, width, theme):
    context = browser.new_context(viewport={'width': width, 'height': 820})
    page = context.new_page()
    page.set_default_timeout(6500)
    page.add_init_script("""localStorage.setItem('chat-demo:locale','zh-CN')""")
    page.emulate_media(color_scheme=theme)
    page.route('**/api/app-auth/status', lambda r: r.fulfill(json={'ok': True, 'enabled': False}))
    errors, model_calls = [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda req: model_calls.append(req.url) if '/chat/completions' in req.url else None)

    def exam():
        button(page, '学习模式').click()
        button(page, '考公备考').click()
        button(page, '去刷题').click()

    def history_count():
        return page.evaluate("""() => new Promise((resolve, reject) => {
          const req = indexedDB.open('chat-demo-civil-question-banks')
          req.onsuccess = () => {
            const db = req.result
            const n = db.transaction('attemptHistory').objectStore('attemptHistory').count()
            n.onsuccess = () => { db.close(); resolve(n.result) }
            n.onerror = () => reject(n.error)
          }
          req.onerror = () => reject(req.error)
        })""")

    def options(scope):
        return scope.get_by_role('group', name='选择答案').get_by_role('button')

    def preview(label):
        scroll = page.locator('[class*="stageScroll"]').first
        assert scroll.evaluate("s => s.scrollWidth <= s.clientWidth + 1")
        if out:
            directory = Path(out)
            directory.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=directory / f'{label}-{width}-{theme}.png')

    def mistakes(n):
        button(page, f'我的错题 {n} 道待复盘').click()

    page.goto(origin)
    exam()
    review = page.get_by_role('region', name='本题库错题复盘')
    retry = page.get_by_role('region', name='错题重练', exact=True)
    summary = page.get_by_role('region', name='本轮重练完成', exact=True)
    mistakes(0)
    expect(review.get_by_text('做过的错题会出现在这里')).to_be_visible()
    button(review, '继续逐题练习').click()
    for _ in range(2):
        options(page).nth(0).click()
        button(page, '下一题').click()
    for _ in range(6):
        button(page, '跳过这题').click()
    options(page).nth(1).click()
    button(page, '提交所选答案').click()
    button(page, '重做本题').click()
    options(page).nth(0).click()  # Unsubmitted normal practice draft.
    mistakes(3)
    expect(review.get_by_role('heading', name='3 道错题待复习')).to_be_visible()
    expect(review.get_by_text('正确答案', exact=True)).to_have_count(0)
    preview('mistakes')
    row = review.get_by_role('button', name='第 2 题 · 单选题', exact=False)
    row.click()
    expect(review.get_by_text('B. 25%', exact=True)).to_be_visible()
    expect(review.get_by_text('A. 20%', exact=True)).to_be_visible()
    row.click()
    expect(review.get_by_text('B. 25%', exact=True)).to_have_count(0)
    button(review, '重做第 2 题').click()
    expect(retry.get_by_text('正确答案', exact=True)).to_have_count(0)
    button(retry, '返回错题列表').click()
    assert history_count() == 3

    button(review, '重练本组 3 题').click()
    expect(retry.get_by_text('多选题', exact=False).first).to_be_visible()
    expect(retry.get_by_text('参考解析', exact=True)).to_have_count(0)
    options(retry).nth(0).click()
    options(retry).nth(2).click()
    button(retry, '提交所选答案').click()
    expect(retry.get_by_text('答对', exact=True)).to_be_visible()
    button(retry, '下一题').click()
    options(retry).nth(0).click()
    expect(retry.get_by_text('答错', exact=True)).to_be_visible()
    button(retry, '下一题').click()
    options(retry).nth(1).click()
    button(retry, '查看本轮结果').click()
    expect(summary.get_by_text('本轮答对 2 / 3 题')).to_be_visible()
    preview('retry-result')
    button(summary, '只练仍答错的 1 题').click()
    expect(retry.get_by_text('参考解析', exact=True)).to_have_count(0)
    options(retry).nth(1).click()
    button(retry, '查看本轮结果').click()
    expect(summary.get_by_text('本轮答对 1 / 1 题')).to_be_visible()
    button(summary, '继续逐题练习').click()
    expect(options(page).nth(0)).to_have_attribute('aria-pressed', 'true')
    expect(options(page).nth(2)).to_have_attribute('aria-pressed', 'false')
    expect(button(page, '提交所选答案')).to_be_enabled()
    mistakes(0)
    expect(review.get_by_text('当前没有待复习的错题')).to_be_visible()
    assert history_count() == 7
    button(review, '返回刷题').click()
    expect(button(page, '我的错题 0 道待复盘')).to_be_focused()

    # Once persisted, refresh and returning to the bank must keep the corrected list.
    page.reload()
    exam()
    expect(button(page, '我的错题 0 道待复盘')).to_be_visible()
    # Follow the shortcut from a graded timed run to the mistakes in this bank.
    button(page, '限时训练 10 题 · 10 分钟').click()
    quiz = page.get_by_role('region', name='限时训练', exact=True)
    wrong = page.evaluate("""() => {
      const q = JSON.parse(sessionStorage.getItem('study:exam:timed:warmup'))
      const [, options, key] = JSON.parse(q.questions[0][1])
      return options.findIndex((_, i) => !key.includes(i))
    }""")
    options(quiz).nth(wrong).click()
    button(quiz, '交卷').click()
    button(page.get_by_role('dialog'), '交卷').click()
    results = page.get_by_role('region', name='限时训练成绩')
    button(results, '去复习错题').click()
    expect(review.get_by_text('1 道错题待复习')).to_be_visible()
    assert history_count() == 8
    if width == 1280:
        # Add more mistakes than fit in one review group.
        button(review, '返回刷题').click()
        button(page, '跳过这题').click()  # Q9 -> Q10
        button(page, '跳过这题').click()  # Q10 -> Q1
        for choice in (0, 0, 0, 1, 1, 0, 0):
            options(page).nth(choice).click()
            button(page, '下一题').click()
        page.get_by_role('button', name='我的错题', exact=False).click()
        button(review, '下一组').click()
        expect(review.get_by_text('第 2 / 2 组')).to_be_visible()
        button(review, '上一组').click()
        button(review, '重练本组 6 题').click()
        expect(retry.get_by_role('heading', level=3)).to_be_focused()
        # Correct Q7 then leave immediately. Nothing is recorded for the other five.
        options(retry).nth(3).click()
        button(retry, '返回错题列表').click()
        expect(button(review, '重做第 7 题')).to_have_count(0)
        assert history_count() == 16
    assert not errors and not model_calls, (errors, model_calls)
    context.close()
    print(f'PASS retry, disclosure, draft, history, timed handoff at {width}px ({theme})', flush=True)


if __name__ == '__main__':
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen(['node', 'proxy/server.mjs', '--local'], cwd=ROOT,
                            env=dict(os.environ, PORT=str(port)), stdout=subprocess.PIPE, text=True)
    try:
        assert 'http://' in proc.stdout.readline()
        with sync_playwright() as pw:
            custom = os.environ.get('CHROME_PATH')
            browser = pw.chromium.launch(**({'executable_path': custom} if custom else {'channel': 'chrome'}))
            for width, theme in [(1280, 'light'), (390, 'light'), (320, 'dark')]:
                check_view(browser, f'http://127.0.0.1:{port}', width, theme)
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
