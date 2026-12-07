import { z } from 'zod'

export const pdfOptions = z.strictObject({
  paperSize: z.enum(['A4', 'Letter']).default('A4'),
  filename: z.string().trim().min(1).max(220).optional(),
})

export function pdfFilename(name: string) {
  const stem = Array.from(name.trim().normalize('NFC').replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '-').replace(/^[-_]+|[-_]+$/g, '')).slice(0, 100).join('')
  return `${!stem || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(stem) ? 'Resume' : stem}.pdf`
}
