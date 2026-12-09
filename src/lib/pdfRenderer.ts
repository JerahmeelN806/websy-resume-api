import { chromium } from 'playwright-core'
import type { Browser, Route } from 'playwright-core'

export type PaperSize = 'A4' | 'Letter'
export type DocumentInput = { title: string; template: string; data: unknown; paperSize: PaperSize; kind?: 'cover-letter' }

const virtualOrigin = 'https://websy-pdf.invalid'
const entryPath = '/pdf-renderer.html'
const assetPath = /^\/assets\/[a-z0-9_-]+\.(?:js|css|woff2?)$/i
const assetBudget = 8 * 1024 * 1024
const pdfBudget = 15 * 1024 * 1024
const resourceTypes = new Set(['document', 'script', 'stylesheet', 'font'])
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

export function parseRendererOrigin(value: string | undefined): URL {
  if (!value) throw new Error('PDF_RENDERER_ORIGIN is missing')
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('Invalid PDF renderer scheme')
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Expected a renderer origin')
  return url
}

export function rendererAssetPath(url: URL, method: string, type: string): string | null {
  if (url.origin !== virtualOrigin || url.search || method !== 'GET' || !resourceTypes.has(type)) return null
  if (type === 'document') return url.pathname === entryPath ? entryPath : null
  return assetPath.test(url.pathname) ? url.pathname : null
}

async function readAsset(response: globalThis.Response, limit: number, consume: (bytes: number) => void) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Renderer asset exceeds the size limit')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      consume(value.byteLength)
      size += value.byteLength
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function untilAborted<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(run).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export async function renderResumePdf(input: DocumentInput, origin: URL, signal: AbortSignal) {
  let browser: Browser | undefined
  try {
    signal.throwIfAborted()
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
      timeout: 10_000,
    })
    signal.throwIfAborted()
    const instance = browser
    return await untilAborted(async () => {
      const context = await instance.newContext({ serviceWorkers: 'block', acceptDownloads: false, colorScheme: 'light' })
      let remaining = assetBudget
      let loadCount = 0
      let loaded = false
      await context.routeWebSocket('**/*', (socket) => socket.close())
      await context.route('**/*', async (route: Route) => {
        const request = route.request()
        try {
          const type = request.resourceType()
          const path = rendererAssetPath(new URL(request.url()), request.method(), type)
          // After the trusted renderer starts, only its already referenced
          // font assets may be fetched. No resume values enter a URL.
          if (!path || (loaded && type !== 'font') || ++loadCount > 32) {
            await route.abort()
            return
          }
          const upstream = await fetch(new URL(path, origin), {
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
          })
          if (!upstream.ok) {
            await upstream.body?.cancel()
            throw new Error('Could not load renderer asset')
          }
          const contentType = upstream.headers.get('content-type') || 'application/octet-stream'
          const body = await readAsset(upstream, remaining, (bytes) => {
            remaining -= bytes
            if (remaining < 0) throw new Error('Renderer assets exceed the size limit')
          })
          await route.fulfill({ body, contentType, headers: { 'content-security-policy': csp, 'x-content-type-options': 'nosniff' } })
        } catch {
          await route.abort().catch(() => {})
        }
      })
      const page = await context.newPage()
      page.setDefaultTimeout(9000)
      const entry = await page.goto(virtualOrigin + entryPath, { waitUntil: 'load', timeout: 9000 })
      if (!entry?.ok()) throw new Error('PDF renderer unavailable')
      await page.waitForFunction(() => typeof Reflect.get(window, 'websyRenderPdfV1') === 'function')
      loaded = true
      await page.emulateMedia({ media: 'print' })
      await page.evaluate(async (payload) => {
        if (payload.kind === 'cover-letter' && Reflect.get(window, 'websySupportsCoverLetterPdf') !== true) {
          throw new Error('Cover letter PDF renderer unavailable')
        }
        const render = Reflect.get(window, 'websyRenderPdfV1')
        await render(payload)
      }, input)
      const pdf = await page.pdf({
        format: input.paperSize, preferCSSPageSize: true, printBackground: true, tagged: true,
      })
      if (pdf.byteLength > pdfBudget) throw new Error('Generated PDF exceeds the size limit')
      return pdf
    }, signal)
  } finally {
    await browser?.close().catch(() => {})
  }
}
