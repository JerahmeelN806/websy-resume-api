import { randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { publicResumeData, shareConfig, shareSlug } from '../lib/resumeShare.js'

const idSchema = z.uuid()
const shareSelect = { slug: true, contactFields: true } as const
const missing = { error: { message: 'Resume not found.' } }
const unavailable = { error: { message: 'This resume link is unavailable.' } }
const sharingAllowed = (preferences: unknown) =>
  !preferences || typeof preferences !== 'object' || !('allowPublicSharing' in preferences) || preferences.allowPublicSharing !== false

export const publicShareLimiter = rateLimit({
  windowMs: 60_000, limit: 75, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: { message: 'Too many requests. Try again shortly.' } },
})

export async function getResumeShare(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json({ error: { message: 'Invalid resume ID.' } })
  const resume = await prisma.resume.findFirst({
    where: { id: id.data, userId: req.userId! },
    select: { share: { select: shareSelect } },
  })
  if (!resume) return res.status(404).json(missing)
  return res.json({ share: resume.share })
}

export async function saveResumeShare(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const id = idSchema.safeParse(req.params.id)
  const parsed = shareConfig.safeParse(req.body)
  if (!id.success || !parsed.success) return res.status(400).json({ error: { message: 'Check the resume sharing settings.' } })
  const share = await prisma.$transaction(async tx => {
    const [owner] = await tx.$queryRaw<{ preferences: unknown }[]>`SELECT "preferences" FROM "User" WHERE "id" = ${req.userId!} FOR UPDATE`
    if (!owner || !sharingAllowed(owner.preferences)) return 'disabled' as const
    const owned = await tx.resume.findFirst({
      where: { id: id.data, userId: req.userId! }, select: { id: true },
    })
    if (!owned) return null
    const { regenerate, contactFields } = parsed.data
    const slug = randomBytes(32).toString('base64url')
    return tx.resumeShare.upsert({
      where: { resumeId: owned.id }, create: { resumeId: owned.id, slug, contactFields },
      update: { contactFields, ...(regenerate ? { slug } : {}) }, select: shareSelect,
    })
  })
  if (share === 'disabled') return res.status(403).json({ error: { message: 'Public sharing is disabled in your privacy settings.' } })
  if (!share) return res.status(404).json(missing)
  return res.json({ share })
}

export async function revokeResumeShare(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json({ error: { message: 'Invalid resume ID.' } })
  const resume = await prisma.resume.findFirst({ where: { id: id.data, userId: req.userId! }, select: { id: true } })
  if (!resume) return res.status(404).json(missing)
  await prisma.resumeShare.deleteMany({ where: { resumeId: resume.id, resume: { userId: req.userId! } } })
  return res.status(204).send()
}

export async function getPublicResume(req: Request, res: Response) {
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
  })
  const slug = shareSlug.safeParse(req.params.slug)
  if (!slug.success) return res.status(404).json(unavailable)
  const share = await prisma.resumeShare.findUnique({
    where: { slug: slug.data },
    select: { contactFields: true, resume: { select: { data: true, template: true, user: { select: { preferences: true } } } } },
  })
  if (!share || !sharingAllowed(share.resume.user.preferences)) return res.status(404).json(unavailable)
  return res.json({ template: share.resume.template, data: publicResumeData(share.resume.data, share.contactFields) })
}
