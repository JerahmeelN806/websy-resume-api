import { createHash } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { authenticate } from '../middleware/authenticate.js'

const category = z.enum(['achievement', 'work', 'skill', 'project', 'certification', 'education', 'bullet'])
const entry = z.strictObject({ category, title: z.string().trim().min(1).max(150), content: z.string().trim().max(6000) })
const page = z.coerce.number().int().min(1).max(10_000).default(1)
const query = z.object({ search: z.string().trim().max(100).default(''), category: category.optional(), page })
const idSchema = z.uuid()
const order = [{ updatedAt: 'desc' }, { id: 'desc' }] as const
const invalid = { error: { message: 'Check the career workspace details.' } }
const missing = { error: { message: 'This item or its linked application was not found.' } }
const existing = { error: { message: 'An entry with this title and content already exists in that category.' } }
const responseFields = { id: true, title: true, category: true, content: true, createdAt: true, updatedAt: true } as const
const canonical = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
const fingerprint = ({ category, title, content }: z.infer<typeof entry>) => createHash('sha256')
  .update(JSON.stringify([category, canonical(title), canonical(content)]))
  .digest('hex')
const answer = z.strictObject({
  question: z.string().trim().min(1).max(280),
  situation: z.string().max(3000).default(''), task: z.string().max(3000).default(''),
  action: z.string().max(3000).default(''), result: z.string().max(3000).default(''),
})
const preparation = z.strictObject({
  title: z.string().trim().min(1).max(150),
  applicationId: z.uuid().nullable().default(null),
  data: z.strictObject({
    notes: z.string().max(12_000).default(''),
    checklist: z.array(z.string().max(60)).max(12).default([]),
    answers: z.array(answer).max(20).default([]),
  }).refine(value => JSON.stringify(value).length <= 80_000).optional(),
})

export const careerRouter = Router()
careerRouter.use(authenticate)
careerRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })

careerRouter.get('/achievements', async (req, res) => {
  const parsed = query.safeParse(req.query)
  if (!parsed.success) return res.status(400).json(invalid)
  const { search, category, page } = parsed.data
  const where = {
    userId: req.userId!, ...(category ? { category } : {}),
    ...(search ? { OR: [
      { title: { contains: search, mode: 'insensitive' as const } },
      { content: { contains: search, mode: 'insensitive' as const } },
    ] } : {}),
  }
  const [entries, total] = await prisma.$transaction([
    prisma.careerAchievement.findMany({ where, orderBy: [...order], select: responseFields, skip: (page - 1) * 20, take: 20 }),
    prisma.careerAchievement.count({ where }),
  ])
  return res.json({ entries, pages: Math.ceil(total / 20) })
})
careerRouter.post('/achievements', async (req, res) => {
  const input = entry.safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  try {
    const saved = await prisma.careerAchievement.create({ data: { ...input.data, userId: req.userId!, fingerprint: fingerprint(input.data) }, select: responseFields })
    return res.status(201).json({ entry: saved })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') return res.status(409).json(existing)
    throw error
  }
})
careerRouter.patch('/achievements/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  const input = entry.safeParse(req.body)
  if (!id.success || !input.success) return res.status(400).json(invalid)
  try {
    const [saved] = await prisma.careerAchievement.updateManyAndReturn({
      where: { id: id.data, userId: req.userId! },
      data: { ...input.data, fingerprint: fingerprint(input.data) }, select: responseFields,
    })
    if (!saved) return res.status(404).json(missing)
    return res.json({ entry: saved })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') return res.status(409).json(existing)
    throw error
  }
})
careerRouter.delete('/achievements/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const result = await prisma.careerAchievement.deleteMany({ where: { id: id.data, userId: req.userId! } })
  return result.count ? res.status(204).send() : res.status(404).json(missing)
})

careerRouter.get('/interviews', async (req, res) => {
  const parsed = page.safeParse(req.query.page)
  if (!parsed.success) return res.status(400).json(invalid)
  const where = { userId: req.userId! }
  const [plans, total, applications] = await prisma.$transaction([
    prisma.interviewPreparation.findMany({ where, select: { id: true, title: true, applicationId: true, updatedAt: true },
      orderBy: [...order], skip: (parsed.data - 1) * 20, take: 20 }),
    prisma.interviewPreparation.count({ where }),
    prisma.application.findMany({ where, select: { id: true, role: true, company: true }, orderBy: { updatedAt: 'desc' } }),
  ])
  return res.json({ plans, applications, pages: Math.ceil(total / 20) })
})
careerRouter.get('/interviews/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const plan = await prisma.interviewPreparation.findFirst({ where: { id: id.data, userId: req.userId! } })
  return plan ? res.json({ plan }) : res.status(404).json(missing)
})
careerRouter.post('/interviews', async (req, res) => {
  const input = preparation.safeParse(req.body)
  if (!input.success) return res.status(400).json(invalid)
  if (input.data.applicationId && !await prisma.application.count({ where: { id: input.data.applicationId, userId: req.userId! } })) return res.status(404).json(missing)
  const plan = await prisma.interviewPreparation.create({ data: { ...input.data, userId: req.userId! } })
  return res.status(201).json({ plan })
})
careerRouter.patch('/interviews/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  const input = preparation.safeParse(req.body)
  if (!id.success || !input.success) return res.status(400).json(invalid)
  if (input.data.applicationId && !await prisma.application.count({ where: { id: input.data.applicationId, userId: req.userId! } })) return res.status(404).json(missing)
  const [plan] = await prisma.interviewPreparation.updateManyAndReturn({
    where: { id: id.data, userId: req.userId! }, data: input.data,
  })
  return plan ? res.json({ plan }) : res.status(404).json(missing)
})
careerRouter.delete('/interviews/:id', async (req, res) => {
  const id = idSchema.safeParse(req.params.id)
  if (!id.success) return res.status(400).json(invalid)
  const result = await prisma.interviewPreparation.deleteMany({ where: { id: id.data, userId: req.userId! } })
  return result.count ? res.status(204).send() : res.status(404).json(missing)
})
