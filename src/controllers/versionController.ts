import type { Request, Response } from 'express'
import { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'

const maxVersions = 40
const maxAutomatic = 15
const interval = 10 * 60 * 1000
const resumeId = z.object({ id: z.uuid() })
const versionId = resumeId.extend({ version: z.uuid() })
const versionInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('checkpoint'), name: z.string().trim().min(1).max(80) }),
  z.strictObject({ kind: z.literal('automatic') }),
])
const meta = { id: true, label: true, title: true, kind: true, template: true, createdAt: true } as const
const missing = { error: { message: 'Resume or version not found.' } }
const invalid = { error: { message: 'Please check the version request.' } }
const order = [{ createdAt: 'desc' }, { id: 'desc' }] as const

async function lockResume(tx: Prisma.TransactionClient, id: string, userId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]> `
    SELECT "id" FROM "Resume" WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE
  `
  if (!rows.length) return null
  return tx.resume.findUnique({ where: { id }, select: { title: true, template: true, data: true } })
}

async function prune(tx: Prisma.TransactionClient, resumeId: string) {
  const automatic = await tx.resumeVersion.findMany({
    where: { resumeId, kind: 'automatic' }, orderBy: [...order], skip: maxAutomatic, select: { id: true },
  })
  const all = await tx.resumeVersion.findMany({
    where: { resumeId }, orderBy: [...order], skip: maxVersions, select: { id: true },
  })
  const expired = [...automatic, ...all].map(item => item.id)
  if (expired.length) await tx.resumeVersion.deleteMany({ where: { resumeId, id: { in: expired } } })
}

export async function listVersions(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const match = resumeId.safeParse(req.params)
  if (!match.success) return res.status(400).json(invalid)
  const resume = await prisma.resume.findFirst({
    where: { id: match.data.id, userId: req.userId! },
    select: { versions: { select: meta, orderBy: [...order], take: maxVersions } },
  })
  if (!resume) return res.status(404).json(missing)
  return res.json({ versions: resume.versions })
}

export async function getVersion(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const match = versionId.safeParse(req.params)
  if (!match.success) return res.status(400).json(invalid)
  const version = await prisma.resumeVersion.findFirst({
    where: { id: match.data.version, resumeId: match.data.id, resume: { userId: req.userId! } },
    select: { ...meta, data: true },
  })
  if (!version) return res.status(404).json(missing)
  return res.json({ version })
}

export async function createVersion(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const match = resumeId.safeParse(req.params)
  const input = versionInput.safeParse(req.body)
  if (!match.success || !input.success) return res.status(400).json(invalid)
  const id = match.data.id
  const spec = input.data
  const result = await prisma.$transaction(async tx => {
    const resume = await lockResume(tx, id, req.userId!)
    if (!resume) return { status: 'missing' } as const
    if (spec.kind === 'automatic') {
      const latest = await tx.resumeVersion.findFirst({ where: { resumeId: id }, orderBy: [...order] })
      if (latest && (Date.now() - latest.createdAt.getTime() < interval || (
        latest.title === resume.title && latest.template === resume.template && JSON.stringify(latest.data) === JSON.stringify(resume.data)
      ))) return { status: 'skipped' } as const
    }
    const version = await tx.resumeVersion.create({
      data: {
        resumeId: id, kind: spec.kind, label: spec.kind === 'checkpoint' ? spec.name : null,
        title: resume.title, template: resume.template, data: resume.data as Prisma.InputJsonValue,
      },
      select: meta,
    })
    await prune(tx, id)
    return { status: 'created', version } as const
  })
  if (result.status === 'missing') return res.status(404).json(missing)
  if (result.status === 'skipped') return res.status(204).send()
  return res.status(201).json({ version: result.version })
}

export async function restoreVersion(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const match = versionId.safeParse(req.params)
  if (!match.success) return res.status(400).json(invalid)
  const { id, version: selected } = match.data
  const resume = await prisma.$transaction(async tx => {
    const current = await lockResume(tx, id, req.userId!)
    if (!current) return null
    const restored = await tx.resumeVersion.findFirst({
      where: { id: selected, resumeId: id }, select: { title: true, template: true, data: true },
    })
    if (!restored) return null
    await tx.resumeVersion.create({ data: {
      resumeId: id, kind: 'pre-restore', label: 'Before restore',
      title: current.title, template: current.template, data: current.data as Prisma.InputJsonValue,
    } })
    const updated = await tx.resume.update({
      where: { id }, data: { title: restored.title, template: restored.template, data: restored.data as Prisma.InputJsonValue },
    })
    await prune(tx, id)
    return updated
  })
  if (!resume) return res.status(404).json(missing)
  return res.json({ resume })
}
