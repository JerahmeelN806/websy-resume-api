import jwt from 'jsonwebtoken'
import type { Request, Response } from 'express'
import { prisma } from './prisma.js'

const duration = 7 * 24 * 60 * 60 * 1000
const cookieName = 'websy_session'
const cookieOptions = () => ({
  httpOnly: true, secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.SESSION_COOKIE_SAMESITE === 'none' && process.env.NODE_ENV === 'production' ? 'none' as const : 'lax' as const,
  path: '/api',
})
export const cookieEnabled = () => process.env.SESSION_COOKIE_ENABLED === 'true'
export const trustedOrigin = (origin: string | undefined) =>
  Boolean(origin && process.env.CLIENT_URL?.split(',').some(configured => configured.trim() === origin))
export const cookieConsent = (req: Request) => cookieEnabled() && req.get('X-Websy-Client') === 'cookie' && trustedOrigin(req.get('Origin'))

export function readSessionCookie(req: Request) {
  if (!cookieEnabled()) return undefined
  return req.headers.cookie?.split(';').find(part => part.trimStart().startsWith(cookieName + '='))?.split('=')[1]
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(cookieName, cookieOptions())
}

export async function createSession(req: Request, res: Response, userId: string, passwordHash?: string) {
  const token = await prisma.$transaction(async tx => {
    const [user] = await tx.$queryRaw<{ password: string }[]>`SELECT "password" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    if (!user || (passwordHash && user.password !== passwordHash)) return null
    await tx.userSession.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } })
    const session = await tx.userSession.create({
      data: { userId, device: req.get('User-Agent')?.slice(0, 250), expiresAt: new Date(Date.now() + duration) },
      select: { id: true },
    })
    const cutoff = await tx.userSession.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 20, select: { id: true } })
    if (cutoff.length) await tx.userSession.deleteMany({ where: { userId, id: { in: cutoff.map(item => item.id) } } })
    return jwt.sign({ userId, sessionId: session.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '7d' })
  })
  if (!token) return null
  if (!cookieConsent(req)) return { token }
  res.cookie(cookieName, token, { ...cookieOptions(), maxAge: duration })
  return { cookieSession: true }
}
