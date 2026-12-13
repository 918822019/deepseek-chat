const encoder = new TextEncoder()
const smtpLine = /^([0-9]{3})(?:([ -]).*)?$/

const encodeBase64 = (value) => btoa(String.fromCharCode(...encoder.encode(value)))

export function isSmtpMailbox(value) {
  return (
    typeof value === 'string' &&
    value.length <= 254 &&
    /^[A-Z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i.test(value)
  )
}

export async function sendQqSmtpEmail(socket, { from, to, subject, text, password }) {
  let timeout
  // A failed setup or read may reject these before the SMTP conversation reads the socket.
  void socket.opened.catch(() => {})
  void socket.closed.catch(() => {})
  try {
    return await Promise.race([
      smtpConversation(socket, { from, to, subject, text, password }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('SMTP delivery timed out')), 10000)
      }),
    ])
  } finally {
    clearTimeout(timeout)
    await socket.close().catch(() => {})
  }
}

async function smtpConversation(socket, { from, to, subject, text, password }) {
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  const decoder = new TextDecoder()
  let remaining = ''

  async function expect(allowed, command) {
    if (command !== undefined) {
      await writer.write(encoder.encode(command + '\r\n'))
    }
    for (;;) {
      let end = remaining.indexOf('\r\n')
      while (end === -1) {
        const { done, value } = await reader.read()
        if (done) throw new Error('SMTP connection closed before a reply')
        remaining += decoder.decode(value, { stream: true })
        if (remaining.length > 32768) throw new Error('SMTP response is too large')
        end = remaining.indexOf('\r\n')
      }
      const line = smtpLine.exec(remaining.slice(0, end))
      if (!line) throw new Error('Invalid SMTP response')
      remaining = remaining.slice(end + 2)
      if (line[2] === '-') continue
      const status = Number(line[1])
      if (!allowed.includes(status)) {
        const error = new Error('SMTP command rejected')
        error.status = status
        throw error
      }
      return
    }
  }

  try {
    await expect([220])
    await expect([250], 'EHLO deepseek-chat.cipherchat1.dpdns.org')
    await expect([334], 'AUTH LOGIN')
    await expect([334], encodeBase64(from))
    await expect([235], encodeBase64(password))
    await expect([250], `MAIL FROM:<${from}>`)
    await expect([250, 251, 252], `RCPT TO:<${to}>`)
    await expect([354], 'DATA')
    const message = [
      `From: DeepSeek Chat <${from}>`,
      `To: <${to}>`,
      `Subject: =?UTF-8?B?${encodeBase64(subject)}?=`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64(text)
        .match(/.{1,76}/g)
        .join('\r\n'),
      '.',
    ].join('\r\n')
    await expect([250], message)
    return 'sent'
  } catch (error) {
    if (error.status >= 400 && error.status < 500) return 'rate-limit'
    throw error
  } finally {
    reader.releaseLock()
    writer.releaseLock()
  }
}
