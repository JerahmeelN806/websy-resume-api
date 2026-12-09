import { Router } from 'express'
import { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client.js'
import { authenticate } from '../middleware/authenticate.js'
import { prisma } from '../lib/prisma.js'

const status = z.enum(['saved', 'applied', 'interviewing', 'offer_received', 'rejected', 'withdrawn'])
const date = z.iso.date().transform(value => new Date(`${value}T00:00:00.000Z`)).nullable().optional()
const reference = z.uuid().nullable().optional()
const jobUrl = z.string().trim().max(1500).refine(value => {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) && !url.username && !url.password
  } catch { return false }
}).nullable().optional()
const application = z.strictObject({
  company: z.string().trim().min(1).max(120),
  role: z.string().trim().min(1).max(150),
  status,
  notes: z.string().max(12_000).nullable().optional(),
  jobDescription: z.string().max(30_000).nullable().optional(),
  salary: z.string().trim().max(150).nullable().optional(),
  jobUrl, appliedOn: date, interviewOn: date, followUpOn: date,
  resumeId: reference,
  coverLetterIds: z.array(z.uuid()).max(20).transform(items => [...new Set(items)]).optional(),
})
const sort = {
  recent: { updatedAt: 'desc' },
  company: { company: 'asc' },
  role: { role: 'asc' },
  follow_up: { followUpOn: { sort: 'asc', nulls: 'last' } },
} as const
const query = z.object({
  search: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).max(10_000).default(1),
  status: status.optional(), sort: z.enum(['recent', 'company', 'role', 'follow_up']).default('recent'),
})
const linked = { coverLetters: { select: { id: true, title: true } }, resume: { select: { id: true, title: true } } } as const
const notFound = { error: { message: 'Application or linked document not found.' } }
const invalid = { error: { message: 'Check the required fields, dates and job URL.' } }

async function validLinks(tx: Prisma.TransactionClient, userId: string, resumeId?: string | null, letterIds?: string[]) {
  if (resumeId && !await tx.resume.count({ where: { id: resumeId, userId } })) return false
  if (letterIds?.length && await tx.coverLetter.count({ where: { id: { in: letterIds }, userId } }) !== letterIds.length) return false
  return true
}
async function linkLetters(tx: Prisma.TransactionClient, userId: string, applicationId: string, ids?: string[]) {
  if (!ids) return
  await tx.coverLetter.updateMany({
    where: { userId, applicationId, id: { notIn: ids } }, data: { applicationId: null },
  })
  if (ids.length) await tx.coverLetter.updateMany({
    where: { userId, id: { in: ids } }, data: { applicationId },
  })
}

export const applicationRouter = Router()
applicationRouter.use(authenticate)
applicationRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })

applicationRouter.get('/links', async (req, res) => {
  const userId = req.userId!
  const [resumes, letters] = await prisma.$transaction([
    prisma.resume.findMany({ where: { userId }, select: { id: true, title: true }, orderBy: { title: 'asc' } }),
    prisma.coverLetter.findMany({ where: { userId }, select: { id: true, title: true, applicationId: true }, orderBy: { title: 'asc' } }),
  ])
  return res.json({ resumes, letters })
})

applicationRouter.get('/', async (req, res) => {
  const input = query.safeParse(req.query)
  if (!input.success) return res.status(400).json(invalid)
  const userId = req.userId!
  const { page, search, sort: order, status: selected } = input.data
  const where: Prisma.ApplicationWhereInput = {
    userId, ...(selected ? { status: selected } : {}),
    ...(search ? { OR: [{ company: { contains: search, mode: 'insensitive' } }, { role: { contains: search, mode: 'insensitive' } }] } : {}),
  }
  const [applications, total, stats] = await prisma.$transaction([
    prisma.application.findMany({ where, include: linked, orderBy: [sort[order], { id: 'asc' }], skip: (page - 1) * 30, take: 30 }),
    prisma.application.count({ where }),
    prisma.application.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
  ])
  return res.json({ applications, total, page, pages: Math.ceil(total / 30),
    stats: Object.fromEntries(stats.map(entry => [entry.status, entry._count._all])) })
})

applicationRouter.post('/', async (req, res) => {
  const input = application.safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  const userId = req.userId!
  const { coverLetterIds, ...data } = input.data
  const saved = await prisma.$transaction(async tx => {
    if (!await validLinks(tx, userId, data.resumeId, coverLetterIds)) return null
    const created = await tx.application.create({ data: { ...data, userId } })
    await linkLetters(tx, userId, created.id, coverLetterIds)
    return tx.application.findUnique({ where: { id: created.id }, include: linked })
  })
  if (!saved) return res.status(404).json(notFound)
  return res.status(201).json({ application: saved })
})

applicationRouter.patch('/:id', async (req, res) => {
  const key = z.uuid().safeParse(req.params.id)
  const input = application.partial().safeParse(req.body)
  if (!key.success || !input.success) return res.status(400).json(invalid)
  const id = key.data
  const userId = req.userId!
  const { coverLetterIds, ...data } = input.data
  const saved = await prisma.$transaction(async tx => {
    if (!await validLinks(tx, userId, data.resumeId, coverLetterIds)) return null
    const updated = await tx.application.updateMany({ where: { id, userId }, data })
    if (!updated.count) return null
    await linkLetters(tx, userId, id, coverLetterIds)
    return tx.application.findFirst({ where: { id, userId }, include: linked })
  })
  if (!saved) return res.status(404).json(notFound)
  return res.json({ application: saved })
})

applicationRouter.delete('/:id', async (req, res) => {
  const key = z.uuid().safeParse(req.params.id)
  if (!key.success) return res.status(400).json(invalid)
  const removed = await prisma.application.deleteMany({ where: { id: key.data, userId: req.userId! } })
  if (!removed.count) return res.status(404).json(notFound)
  return res.status(204).send()
})
