import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRendererOrigin, rendererAssetPath } from '../dist/src/lib/pdfRenderer.js'
import { pdfFilename, pdfOptions } from '../dist/src/lib/pdfOptions.js'

test('export options accept only supported sizes and filename', () => {
  assert.deepEqual(pdfOptions.parse({}), { paperSize: 'A4' })
  assert.equal(pdfOptions.parse({ paperSize: 'Letter' }).paperSize, 'Letter')
  assert.equal(pdfOptions.safeParse({ paperSize: 'A3' }).success, false)
  assert.equal(pdfOptions.safeParse({ url: 'https://example.com/' }).success, false)
  assert.equal(pdfOptions.safeParse({ data: {} }).success, false)
})

test('filenames are bounded, printable and preserve accented names', () => {
  assert.equal(pdfFilename('  Zoë García Resume.pdf '), 'Zoë-García-Resume.pdf')
  assert.equal(pdfFilename('../../Resume\r\n'), 'Resume.pdf')
  assert.equal(pdfFilename('CON'), 'Resume.pdf')
  assert.equal(pdfFilename('x'.repeat(250)).length, 104)
})

test('renderer accepts an explicit HTTPS or development loopback origin only', () => {
  assert.equal(parseRendererOrigin('https://websy.example/').origin, 'https://websy.example')
  assert.equal(parseRendererOrigin('http://127.0.0.1:4173').port, '4173')
  for (const origin of [undefined, 'http://websy.example', 'file:///tmp', 'https://example.com/page', 'https://name@example.com', 'https://example.com/?q=1']) {
    assert.throws(() => parseRendererOrigin(origin))
  }
})

test('only the renderer document and built assets can be requested', () => {
  const base = 'https://websy-pdf.invalid'
  const path = (url, type, method = 'GET') => rendererAssetPath(new URL(url, base), method, type)
  assert.equal(path('/pdf-renderer.html', 'document'), '/pdf-renderer.html')
  assert.equal(path('/assets/font-test.woff2', 'font'), '/assets/font-test.woff2')
  assert.equal(path('/api/resumes', 'document'), null)
  assert.equal(path('/assets/test.js?test=1', 'script'), null)
  assert.equal(path('/assets/test.js', 'fetch'), null)
  assert.equal(path('/assets/test.js', 'script', 'POST'), null)
  assert.equal(path('https://example.com/assets/test.js', 'script'), null)
})
