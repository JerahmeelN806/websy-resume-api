import { createHash, randomBytes } from 'node:crypto'
import { prisma } from './prisma.js'
import { trustedOrigin } from './sessions.js'

export type TokenKind = 'reset' | 'verify'
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
const periods: Record<TokenKind, number> = { reset: 30 * 60 * 1000, verify: 24 * 60 * 60 * 1000 }
const pages: Record<TokenKind, string> = { reset: '/reset-password', verify: '/verify-email' }
const letters = {
  reset: { subject: 'Reset your Websy Resume password', action: 'Reset password', message: 'Use this link to choose a new password. It expires in 30 minutes.' },
  verify: { subject: 'Verify your Websy Resume email address', action: 'Verify email', message: 'Confirm this email address for your Websy Resume account. The link expires in 24 hours.' },
}

function configuration() {
  const { EMAIL_API_KEY, EMAIL_FROM, ACCOUNT_LINK_ORIGIN, EMAIL_API_URL } = process.env
  if (!EMAIL_API_KEY || !EMAIL_FROM || !ACCOUNT_LINK_ORIGIN || !trustedOrigin(ACCOUNT_LINK_ORIGIN)) return undefined
  try {
    const origin = new URL(ACCOUNT_LINK_ORIGIN)
    const url = new URL(EMAIL_API_URL || 'https://api.resend.com/emails')
    const local = (target: URL) => process.env.NODE_ENV !== 'production' && target.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(target.hostname)
    if (![origin, url].every(target => (target.protocol === 'https:' || local(target)) && !target.username && !target.password && !target.hash)) return undefined
    if (origin.origin !== ACCOUNT_LINK_ORIGIN) return undefined
    return { url, from: EMAIL_FROM, key: EMAIL_API_KEY, origin }
  } catch { return undefined }
}

export const emailAvailable = () => Boolean(configuration())

export async function sendAccountLink(userId: string, email: string, kind: TokenKind) {
  const config = configuration()
  if (!config) throw new Error('Email delivery is unavailable.')
  const token = randomBytes(32).toString('base64url')
  const hash = tokenHash(token)
  const issued = await prisma.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${userId} AND "email" = ${email} FOR UPDATE`
    if (!locked.length) return false
    const existing = await tx.accountToken.findFirst({ where: {
      userId, kind, createdAt: { gt: new Date(Date.now() - 60_000) }, expiresAt: { gt: new Date() },
    }, select: { hash: true } })
    if (existing) return false
    await tx.accountToken.deleteMany({ where: { userId, OR: [{ kind }, { expiresAt: { lte: new Date() } }] } })
    await tx.accountToken.create({ data: { hash, userId, kind, expiresAt: new Date(Date.now() + periods[kind]) } })
    return true
  })
  if (!issued) return false
  const url = new URL(pages[kind], config.origin)
  url.hash = new URLSearchParams({ token }).toString()
  const letter = letters[kind]
  const footer = 'If you did not request this email, you can ignore it.'
  try {
    const response = await fetch(config.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { 'authorization': `Bearer ${config.key}`, 'content-type': 'application/json', 'idempotency-key': hash },
      body: JSON.stringify({
        from: config.from, to: [email], subject: letter.subject,
        html: `<div style="max-width:520px;margin:auto;padding:24px;color:#292923;font:16px/1.55 system-ui"><p style="font-weight:700;color:#315e46">Websy Resume</p><h1 style="font:32px Georgia,serif">${letter.subject}</h1><p>${letter.message}</p><p><a style="display:inline-block;padding:10px 16px;border-radius:8px;background:#315e46;color:white" href="${url.href}">${letter.action}</a></p><p style="color:#555">${footer}</p></div>`,
        text: `Websy Resume\n\n${letter.message}\n${url.href}\n\n${footer}`,
      }),
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error('Email provider rejected the request.')
    return true
  } catch (error) {
    await prisma.accountToken.deleteMany({ where: { hash, userId } })
    throw error
  }
}
