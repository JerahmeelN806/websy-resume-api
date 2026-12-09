import type { Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { emailAvailable, sendAccountLink } from '../lib/accountEmail.js'
import { comparePassword, currentPassword, hashPassword, newPassword } from '../lib/password.js'
import { clearSessionCookie, createSession } from '../lib/sessions.js'

const signupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  username: z.string().trim().min(3).max(30).optional(),
  email: z.string().trim().email(),
  password: newPassword,
})

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: currentPassword,
})

export const publicUserSelect = {
  id: true, name: true, username: true, email: true, createdAt: true, emailVerifiedAt: true, preferences: true,
} as const

export async function signup(req: Request, res: Response) {
  const parsed = signupSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: { message: 'Please check your sign-up details.', details: parsed.error.flatten() } })

  const { password, email, ...details } = parsed.data
  const user = await prisma.user.create({
    data: { ...details, email: email.toLowerCase(), password: await hashPassword(password) }, select: publicUserSelect,
  })
  const session = await createSession(req, res, user.id)
  if (emailAvailable()) void sendAccountLink(user.id, user.email, 'verify').catch(() => console.error('Verification email request failed'))
  return res.status(201).json({ ...session, user })
}

export async function login(req: Request, res: Response) {
  const parsed = loginSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: { message: 'Email and password are required.' } })

  const candidate = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() }, select: { ...publicUserSelect, password: true },
  })
  const passwordMatches = await comparePassword(parsed.data.password, candidate?.password)
  if (!candidate || !passwordMatches) return res.status(401).json({ error: { message: 'Invalid email or password.' } })
  const { password, ...user } = candidate
  const session = await createSession(req, res, user.id, password)
  if (!session) return res.status(401).json({ error: { message: 'Invalid email or password.' } })

  return res.json({ ...session, user })
}

export async function me(req: Request, res: Response) {
  const user = await prisma.user.findUnique({ where: { id: req.userId }, select: publicUserSelect })
  if (!user) return res.status(401).json({ error: { message: 'Invalid or expired token.' } })
  return res.json({ user })
}

export async function logout(req: Request, res: Response) {
  if (req.sessionId) await prisma.userSession.deleteMany({ where: { id: req.sessionId, userId: req.userId! } })
  clearSessionCookie(res)
  return res.status(204).send()
}
