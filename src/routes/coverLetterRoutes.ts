import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { authenticate } from '../middleware/authenticate.js'
import { pdfLimiter, sendDocumentPdf } from '../controllers/pdfController.js'
import { pdfOptions } from '../lib/pdfOptions.js'
import type { Prisma } from '../../generated/prisma/client.js'

const field = z.string().max(200).default('')
const letterData = z.strictObject({
  name: field, email: field, phone: field, location: field, company: field, manager: field, role: field, date: field,
  salutation: field, closing: field, body: z.string().max(18_000).default(''),
  layout: z.enum(['classic', 'folio', 'column']).default('classic'),
  typeface: z.enum(['sans', 'serif']).default('sans'),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i).default('#34664e'),
})
const details = z.strictObject({
  title: z.string().trim().min(1).max(150),
  data: letterData.optional(),
  resumeId: z.uuid().nullable().optional(),
  applicationId: z.uuid().nullable().optional(),
})
const idSchema = z.uuid()
const params = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1),
  search: z.string().trim().max(100).default('') })
const invalid = { error: { message: 'Check the cover letter details.' } }
const missing = { error: { message: 'Cover letter not found.' } }
const missingLinks = { error: { message: 'One of the selected documents is unavailable.' } }

async function linksAccessible(userId: string, resumeId: string | null | undefined, applicationId: string | null | undefined) {
  const [resume, application] = await Promise.all([
    resumeId ? prisma.resume.count({ where: { id: resumeId, userId } }) : 1,
    applicationId ? prisma.application.count({ where: { id: applicationId, userId } }) : 1,
  ])
  return resume === 1 && application === 1
}

export const coverLetterRouter = Router()
coverLetterRouter.use(authenticate)
coverLetterRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })
coverLetterRouter.get('/', async (req, res) => {
  const query = params.safeParse(req.query)
  if (!query.success) return res.status(400).json(invalid)
  const { page, search } = query.data
  const where = { userId: req.userId!, ...(search ? { title: { contains: search, mode: 'insensitive' as const } } : {}) }
  const [letters, total] = await prisma.$transaction([
    prisma.coverLetter.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * 20, take: 20 }),
    prisma.coverLetter.count({ where }),
  ])
  return res.json({ letters, page, totalPages: Math.ceil(total / 20) })
})
coverLetterRouter.get('/links', async (req, res) => {
  const [resumes, applications] = await prisma.$transaction([
    prisma.resume.findMany({ where: { userId: req.userId! }, select: { id: true, title: true }, orderBy: { title: 'asc' } }),
    prisma.application.findMany({ where: { userId: req.userId! }, select: { id: true, role: true, company: true }, orderBy: { company: 'asc' } }),
  ])
  return res.json({ resumes, applications })
})
coverLetterRouter.post('/', async (req, res) => {
  const parsed = details.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(invalid)
  if (!await linksAccessible(req.userId!, parsed.data.resumeId, parsed.data.applicationId)) return res.status(404).json(missingLinks)
  const letter = await prisma.coverLetter.create({ data: { ...parsed.data, userId: req.userId! } })
  return res.status(201).json({ letter })
})
coverLetterRouter.get('/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const letter = await prisma.coverLetter.findFirst({ where: { id: id.data, userId: req.userId! } })
  if (!letter) return res.status(404).json(missing)
  return res.json({ letter })
})
coverLetterRouter.patch('/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  const input = details.partial().safeParse(req.body)
  if (!id.success || !input.success) return res.status(400).json(invalid)
  if (!await linksAccessible(req.userId!, input.data.resumeId, input.data.applicationId)) return res.status(404).json(missingLinks)
  const [letter] = await prisma.coverLetter.updateManyAndReturn({ where: { id: id.data, userId: req.userId! }, data: input.data })
  if (!letter) return res.status(404).json(missing)
  return res.json({ letter })
})
coverLetterRouter.delete('/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const deleted = await prisma.coverLetter.deleteMany({ where: { id: id.data, userId: req.userId! } })
  if (!deleted.count) return res.status(404).json(missing)
  return res.status(204).send()
})
coverLetterRouter.post('/:id/duplicate', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const source = await prisma.coverLetter.findFirst({ where: { id: id.data, userId: req.userId! } })
  if (!source) return res.status(404).json(missing)
  const letter = await prisma.coverLetter.create({ data: {
    title: `${source.title.slice(0, 143)} (Copy)`, data: source.data as Prisma.InputJsonValue,
    userId: req.userId!, resumeId: source.resumeId, applicationId: source.applicationId,
  } })
  return res.status(201).json({ letter })
})
coverLetterRouter.post('/:id/pdf', pdfLimiter, async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  const options = pdfOptions.safeParse(req.body ?? {})
  if (!id.success || !options.success) return res.status(400).json(invalid)
  const letter = await prisma.coverLetter.findFirst({ where: { id: id.data, userId: req.userId! }, select: { title: true, data: true } })
  if (!letter) return res.status(404).json(missing)
  return sendDocumentPdf(res, { ...letter, template: 'cover-letter', kind: 'cover-letter', paperSize: options.data.paperSize },
    options.data.filename ?? letter.title)
})
