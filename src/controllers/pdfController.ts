import type { Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { parseRendererOrigin, renderResumePdf } from '../lib/pdfRenderer.js'
import type { DocumentInput } from '../lib/pdfRenderer.js'
import { pdfFilename, pdfOptions } from '../lib/pdfOptions.js'
import { prisma } from '../lib/prisma.js'

const resumeId = z.uuid()
let activeJobs = 0

export const pdfLimiter = rateLimit({
  windowMs: 60_000,
  limit: 8,
  keyGenerator: (request) => request.userId!,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many exports. Wait a minute and try again.' } },
})

export async function exportResumePdf(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store')
  const id = resumeId.safeParse(req.params.id)
  if (!id.success) return res.status(400).json({ error: { message: 'Invalid resume ID.' } })
  const parsed = pdfOptions.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ error: { message: 'Check the filename and choose A4 or US Letter.' } })

  const resume = await prisma.resume.findFirst({
    where: { id: id.data, userId: req.userId! },
    select: { title: true, template: true, data: true },
  })
  if (res.destroyed) return
  if (!resume) return res.status(404).json({ error: { message: 'Resume not found.' } })
  return sendDocumentPdf(res, { ...resume, paperSize: parsed.data.paperSize }, parsed.data.filename ?? `${resume.title}-Resume`)
}

export async function sendDocumentPdf(res: Response, document: DocumentInput, filename: string) {
  if (res.destroyed) return
  if (Buffer.byteLength(JSON.stringify(document.data), 'utf8') > 200 * 1024) {
    return res.status(422).json({ error: { message: 'This document is too large to export.' } })
  }
  if (activeJobs >= 1) {
    res.set('Retry-After', '2')
    return res.status(503).json({ error: { message: 'PDF export is busy. Try again in a moment.' } })
  }

  activeJobs += 1
  const disconnected = new AbortController()
  const onClose = () => { if (!res.writableEnded) disconnected.abort() }
  res.once('close', onClose)
  const deadline = AbortSignal.timeout(25_000)
  try {
    const origin = parseRendererOrigin(process.env.PDF_RENDERER_ORIGIN)
    const pdf = await renderResumePdf(
      document, origin,
      AbortSignal.any([disconnected.signal, deadline]),
    )
    if (!res.destroyed) {
      res.attachment(pdfFilename(filename))
      return res.type('application/pdf').send(pdf)
    }
  } catch {
    if (!res.destroyed) {
      console.error(deadline.aborted ? 'Resume PDF render timed out' : 'Resume PDF render failed')
      return res.status(deadline.aborted ? 504 : 503).json({
        error: { message: deadline.aborted ? 'PDF export timed out. Please try again.' : 'Could not generate your PDF. Please try again.' },
      })
    }
  } finally {
    res.removeListener('close', onClose)
    activeJobs -= 1
  }
}
