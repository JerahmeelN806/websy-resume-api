import type { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { cookieConsent, readSessionCookie } from '../lib/sessions.js'
import { prisma } from '../lib/prisma.js'

const claims = z.object({ userId: z.uuid(), sessionId: z.uuid().optional() })
const invalid = { error: { message: 'Invalid or expired session.' } }

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : undefined
  const token = bearer ?? readSessionCookie(req)

  if (!token) return res.status(401).json({ error: { message: 'Authentication required.' } })
  if (!bearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !cookieConsent(req)) {
    return res.status(403).json({ error: { message: 'The request did not come from the configured Websy client.' } })
  }

  let payload: z.infer<typeof claims>
  try {
    payload = claims.parse(jwt.verify(token, process.env.JWT_SECRET!, { algorithms: ['HS256'] }))
  } catch {
    return res.status(401).json(invalid)
  }
  if (payload.sessionId) {
    const session = await prisma.userSession.findFirst({
      where: { id: payload.sessionId, userId: payload.userId, expiresAt: { gt: new Date() } }, select: { id: true },
    })
    if (!session) return res.status(401).json(invalid)
    req.sessionId = session.id
  } else {
    const user = await prisma.user.findFirst({
      where: { id: payload.userId, passwordChangedAt: null }, select: { id: true },
    })
    if (!user) return res.status(401).json(invalid)
  }
  req.userId = payload.userId
  next()
}
