import { z } from 'zod'

export const contactFields = ['fullName', 'jobTitle', 'email', 'phone', 'location', 'website'] as const
const extras = ['projects', 'certifications', 'languages', 'awards', 'publications', 'interests', 'volunteering', 'references'] as const
export const shareConfig = z.strictObject({
  contactFields: z.array(z.enum(contactFields)).max(contactFields.length).transform(fields => [...new Set(fields)]),
  regenerate: z.boolean().default(false),
})
export const shareSlug = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)

type ObjectValue = Record<string, unknown>
const record = (value: unknown): ObjectValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as ObjectValue : {}
const string = (value: unknown) => typeof value === 'string' ? value : ''
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []

function visibleItems(value: unknown, fields: readonly string[], booleanField?: string) {
  return list(value).flatMap((raw, index) => {
    const item = record(raw)
    if (item.hidden === true) return []
    return [{
      id: String(index + 1),
      ...Object.fromEntries(fields.map(field => [field, string(item[field])])),
      ...(booleanField ? { [booleanField]: item[booleanField] === true } : {}),
    }]
  })
}

export function publicResumeData(raw: unknown, fields: string[]) {
  const data = record(raw)
  const personalInfo = record(data.personalInfo)
  const design = record(data.design)
  const hidden = new Set(list(data.hiddenSections))
  const hiddenSkills = new Set(list(data.hiddenSkills))
  const names = new Map<string, string>()
  const customSections = list(data.customSections).flatMap((item, index) => {
    const section = record(item)
    const oldKey = `custom:${string(section.id)}`
    if (hidden.has(oldKey)) return []
    const id = String(index + 1)
    names.set(oldKey, `custom:${id}`)
    return [{ id, title: string(section.title), items: visibleItems(section.items, ['title', 'organization', 'date', 'description']) }]
  })
  const published = new Set<string>(['summary', 'experience', 'education', 'skills', ...extras].filter(key => !hidden.has(key)))
  const picked = new Set(fields)
  const sidebarSections = list(design.sidebarSections).flatMap(value => {
    const key = string(value)
    if (published.has(key)) return [key]
    const mapped = names.get(key)
    return mapped ? [mapped] : []
  })
  const legacy = { fullName: personalInfo.name, jobTitle: personalInfo.headline, website: personalInfo.linkedin } as const
  return {
    personalInfo: Object.fromEntries(contactFields.flatMap(key => picked.has(key) ? [[key, string(personalInfo[key] ?? legacy[key as keyof typeof legacy])]] : [])),
    ...(published.has('summary') ? { summary: string(data.summary) } : {}),
    ...(published.has('skills') ? { skills: list(data.skills).filter(skill => typeof skill === 'string' && !hiddenSkills.has(skill)) } : {}),
    ...(published.has('experience') ? { experience: visibleItems(data.experience, ['role', 'company', 'startDate', 'endDate', 'description'], 'current') } : {}),
    ...(published.has('education') ? { education: visibleItems(data.education, ['degree', 'school', 'startDate', 'endDate']) } : {}),
    extraSections: Object.fromEntries(extras.filter(key => published.has(key)).map(key => [
      key, visibleItems(record(data.extraSections)[key], ['title', 'organization', 'date', 'description']),
    ])),
    customSections,
    sectionOrder: list(data.sectionOrder).flatMap(value => {
      const key = string(value)
      if (published.has(key)) return [key]
      const mapped = names.get(key)
      return mapped ? [mapped] : []
    }),
    design: { ...Object.fromEntries([
      'template', 'typeface', 'accentColor', 'paperSize', 'fontSize', 'lineSpacing', 'pageMargin', 'sectionSpacing', 'columns',
    ].flatMap(key => typeof design[key] === 'string' || typeof design[key] === 'number' ? [[key, design[key]]] : [])),
      ...(Array.isArray(design.sidebarSections) ? { sidebarSections } : {}),
    },
  }
}
