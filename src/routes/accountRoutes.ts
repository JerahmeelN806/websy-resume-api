import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { publicUserSelect } from '../controllers/authController.js'
import { authenticate } from '../middleware/authenticate.js'
import { emailAvailable, sendAccountLink, tokenHash, type TokenKind } from '../lib/accountEmail.js'
import { comparePassword, currentPassword, hashPassword, newPassword } from '../lib/password.js'
import { prisma } from '../lib/prisma.js'
import { clearSessionCookie } from '../lib/sessions.js'
import type { Prisma } from '../../generated/prisma/client.js'

const email = z.string().trim().email().max(254).transform(value => value.toLowerCase())
const pass = z.strictObject({ currentPassword, password: newPassword })
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const preferences = z.strictObject({
  theme: z.enum(['light', 'dark', 'system']),
  defaultTemplate: z.enum(['Ditgar', 'Azurill', 'Bronzor', 'Chikorita', 'Ditto', 'Gengar', 'Glalie', 'Kakuna', 'Lapras', 'Leafish', 'Meowth', 'Onyx', 'Persian', 'Pikachu', 'Porygon', 'Rhyhorn', 'Scizor', 'Smeargle']),
  paperSize: z.enum(['A4', 'Letter']),
  allowPublicSharing: z.boolean(),
})
const profile = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  username: z.string().trim().min(3).max(30).optional(),
  email: email.optional(),
  currentPassword: currentPassword.optional(),
  preferences: preferences.optional(),
})
const invalid = { error: { message: 'Check the required fields and try again.' } }
const invalidToken = { error: { message: 'This link is invalid, expired, or already used.' } }
const wrongPassword = { error: { message: 'Your current password is incorrect.' } }
const noEmail = { error: { message: 'Email delivery is not configured for Websy Resume.' } }
const throttle = { message: { error: { message: 'Too many account requests. Try again later.' } }, standardHeaders: 'draft-8' as const, legacyHeaders: false }
const recoveryLimit = rateLimit({ ...throttle, windowMs: 15 * 60_000, limit: 8 })
const sensitiveLimit = rateLimit({ ...throttle, windowMs: 15 * 60_000, limit: 12, keyGenerator: req => req.userId! })

async function consume(tx: Prisma.TransactionClient, hash: string, kind: TokenKind) {
  // Lock the owner first, matching the order used for issuing and invalidating tokens.
  const found = await tx.accountToken.findFirst({
    where: { hash, kind, expiresAt: { gt: new Date() } }, select: { userId: true },
  })
  if (!found) return null
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${found.userId} FOR UPDATE`
  if (!locked.length) return null
  const taken = await tx.accountToken.deleteMany({ where: { hash, kind, userId: found.userId, expiresAt: { gt: new Date() } } })
  return taken.count ? found.userId : null
}

export const accountRouter = Router()
accountRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })

accountRouter.post('/forgot-password', recoveryLimit, async (req, res) => {
  const input = z.strictObject({ email }).safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  if (!emailAvailable()) return res.status(503).json(noEmail)
  const user = await prisma.user.findUnique({ where: { email: input.data.email }, select: { id: true, email: true } })
  if (user) void sendAccountLink(user.id, user.email, 'reset').catch(() => console.error('Password reset email request failed'))
  return res.status(202).json({ message: 'If an account can receive email at that address, a reset link will be sent.' })
})
accountRouter.post('/reset-password', recoveryLimit, async (req, res) => {
  const input = z.strictObject({ token, password: newPassword }).safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  const password = await hashPassword(input.data.password)
  const changed = await prisma.$transaction(async tx => {
    const userId = await consume(tx, tokenHash(input.data.token), 'reset')
    if (!userId) return false
    await tx.user.update({ where: { id: userId }, data: { password, passwordChangedAt: new Date() } })
    await tx.userSession.deleteMany({ where: { userId } })
    await tx.accountToken.deleteMany({ where: { userId, kind: 'reset' } })
    return true
  })
  if (!changed) return res.status(400).json(invalidToken)
  clearSessionCookie(res)
  return res.status(204).send()
})
accountRouter.post('/verify-email', recoveryLimit, async (req, res) => {
  const input = z.strictObject({ token }).safeParse(req.body)
  if (!input.success) return res.status(400).json(invalidToken)
  const changed = await prisma.$transaction(async tx => {
    const userId = await consume(tx, tokenHash(input.data.token), 'verify')
    if (!userId) return false
    await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } })
    return true
  })
  return changed ? res.status(204).send() : res.status(400).json(invalidToken)
})

accountRouter.use(authenticate)
accountRouter.get('/', async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: publicUserSelect })
  return res.json({ user, emailAvailable: emailAvailable() })
})
accountRouter.patch('/', sensitiveLimit, async (req, res) => {
  const input = profile.safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  const userId = req.userId!
  const { name, username, email: newEmail, currentPassword, preferences } = input.data
  const current = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, password: true } })
  const emailChanged = Boolean(newEmail && newEmail !== current.email)
  if (emailChanged && (!currentPassword || !await comparePassword(currentPassword, current.password))) return res.status(403).json(wrongPassword)

  const user = await prisma.$transaction(async tx => {
    const [changed] = await tx.user.updateManyAndReturn({
      where: { id: userId, ...(emailChanged ? { password: current.password, email: current.email } : {}) },
      data: { name, username, preferences, ...(emailChanged ? { email: newEmail, emailVerifiedAt: null } : {}) },
      select: publicUserSelect,
    })
    if (!changed) return null
    if (emailChanged) await tx.accountToken.deleteMany({ where: { userId } })
    if (preferences?.allowPublicSharing === false) await tx.resumeShare.deleteMany({ where: { resume: { userId } } })
    return changed
  })
  if (!user) return res.status(409).json({ error: { message: 'The account changed. Reload and try again.' } })
  if (emailChanged && emailAvailable()) void sendAccountLink(user.id, user.email, 'verify').catch(() => console.error('Verification email request failed'))
  return res.json({ user })
})
accountRouter.post('/resend-verification', sensitiveLimit, async (req, res) => {
  if (!emailAvailable()) return res.status(503).json(noEmail)
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { id: true, email: true, emailVerifiedAt: true } })
  if (user.emailVerifiedAt) return res.status(409).json({ error: { message: 'This email address is already verified.' } })
  try {
    const initiated = await sendAccountLink(user.id, user.email, 'verify')
    if (!initiated) return res.status(429).json({ error: { message: 'Wait a minute before requesting another verification email.' } })
    return res.json({ message: 'Verification email submitted for delivery.' })
  } catch {
    return res.status(502).json({ error: { message: 'Email delivery failed. Please try again later.' } })
  }
})
accountRouter.post('/password', sensitiveLimit, async (req, res) => {
  const input = pass.safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  const userId = req.userId!
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { password: true } })
  if (!await comparePassword(input.data.currentPassword, user.password)) return res.status(403).json(wrongPassword)
  const password = await hashPassword(input.data.password)
  const updated = await prisma.$transaction(async tx => {
    const changed = await tx.user.updateMany({ where: { id: userId, password: user.password }, data: { password, passwordChangedAt: new Date() } })
    if (!changed.count) return false
    await tx.userSession.deleteMany({ where: { userId } })
    await tx.accountToken.deleteMany({ where: { userId, kind: 'reset' } })
    return true
  })
  if (!updated) return res.status(409).json({ error: { message: 'The password changed. Sign in and try again.' } })
  clearSessionCookie(res)
  return res.status(204).send()
})
accountRouter.get('/sessions', async (req, res) => {
  const sessions = await prisma.userSession.findMany({
    where: { userId: req.userId!, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' },
    select: { id: true, device: true, createdAt: true, expiresAt: true },
  })
  return res.json({ sessions: sessions.map(session => ({ ...session, current: session.id === req.sessionId })) })
})
accountRouter.delete('/sessions/:id', sensitiveLimit, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const removed = await prisma.userSession.deleteMany({ where: { userId: req.userId!, id: id.data } })
  if (!removed.count) return res.status(404).json({ error: { message: 'Session not found.' } })
  if (id.data === req.sessionId) clearSessionCookie(res)
  return res.status(204).send()
})
accountRouter.get('/export', sensitiveLimit, async (req, res) => {
  const where = { userId: req.userId! }
  const [profile, resumes, coverLetters, applications, achievements, interviews, versions] = await prisma.$transaction([
    prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: publicUserSelect }),
    prisma.resume.findMany({ where, select: { id: true, title: true, template: true, data: true, createdAt: true, updatedAt: true } }),
    prisma.coverLetter.findMany({ where }),
    prisma.application.findMany({ where }),
    prisma.careerAchievement.findMany({ where, select: { id: true, title: true, category: true, content: true, createdAt: true, updatedAt: true } }),
    prisma.interviewPreparation.findMany({ where }),
    prisma.resumeVersion.findMany({ where: { resume: where } }),
  ])
  res.attachment('websy-account-export.json')
  return res.json({ format: 'websy-account', version: 1, profile, resumes, coverLetters, applications, achievements, interviews, versions })
})
accountRouter.delete('/', sensitiveLimit, async (req, res) => {
  const input = z.strictObject({ currentPassword, confirmation: z.literal('DELETE') }).safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { password: true } })
  if (!await comparePassword(input.data.currentPassword, user.password)) return res.status(403).json(wrongPassword)
  const removed = await prisma.user.deleteMany({ where: { id: req.userId!, password: user.password } })
  if (!removed.count) return res.status(409).json({ error: { message: 'The account changed. Sign in and try again.' } })
  clearSessionCookie(res)
  return res.status(204).send()
})
