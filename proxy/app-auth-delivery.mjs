import { isSmtpMailbox, sendQqSmtpEmail } from './app-auth-smtp.mjs'

export function emailDeliveryConfigured(env) {
  if (env.APP_AUTH_MAIL_PROVIDER === 'qq-smtp') {
    return (
      isSmtpMailbox(env.APP_AUTH_QQ_EMAIL) &&
      /@qq\.com$/i.test(env.APP_AUTH_QQ_EMAIL) &&
      Boolean(env.APP_AUTH_QQ_SMTP_CODE?.trim())
    )
  }
  return (
    (env.APP_AUTH_MAIL_PROVIDER === undefined || env.APP_AUTH_MAIL_PROVIDER === 'resend') &&
    Boolean(env.RESEND_API_KEY && env.APP_AUTH_EMAIL_FROM)
  )
}

export const acceptsEmailRecipient = (env, email) =>
  env.APP_AUTH_MAIL_PROVIDER !== 'qq-smtp' || isSmtpMailbox(email)

export async function sendLoginEmail(env, email, code) {
  const subject = 'DeepSeek Chat 登录验证码'
  const text = `你的 DeepSeek Chat 登录验证码是 ${code}，5 分钟内有效。请勿向他人透露验证码。`
  if (env.APP_AUTH_MAIL_PROVIDER === 'qq-smtp') {
    const { connect } = await import('cloudflare:sockets')
    const socket = connect({ hostname: 'smtp.qq.com', port: 465 }, { secureTransport: 'on' })
    return sendQqSmtpEmail(socket, {
      from: env.APP_AUTH_QQ_EMAIL,
      to: email,
      subject,
      text,
      password: env.APP_AUTH_QQ_SMTP_CODE.replace(/\s+/g, ''),
    })
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.APP_AUTH_EMAIL_FROM,
      to: [email],
      subject,
      text,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (response.status === 429) {
    const error = await response.json().catch(() => null)
    if (error?.name === 'daily_quota_exceeded') return 'daily-quota'
    if (error?.name === 'monthly_quota_exceeded') return 'monthly-quota'
    return 'rate-limit'
  }
  void response.body?.cancel().catch(() => {})
  if (!response.ok) throw new Error('Mail delivery failed')
  return 'sent'
}
