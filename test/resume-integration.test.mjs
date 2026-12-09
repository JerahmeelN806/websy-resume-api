import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const testPackage = process.env.WEBSY_TEST_PACKAGE
const cwd = process.env.WEBSY_TEST_RUNTIME ? resolve(process.env.WEBSY_TEST_RUNTIME) : fileURLToPath(new URL('../', import.meta.url))
const host = '127.0.0.1'
const port = 4017
const dbPort = 45731
const base = `http://${host}:${port}`

test('career and account workflows with owner-isolated PostgreSQL fixtures', {
  skip: !testPackage && 'Set WEBSY_TEST_PACKAGE to a directory with PGlite and pglite-socket installed.',
  timeout: 180_000,
}, async () => {
  const dependencies = createRequire(resolve(testPackage, 'package.json'))
  const { PGlite } = dependencies('@electric-sql/pglite')
  const { PGLiteSocketServer } = dependencies('@electric-sql/pglite-socket')
  const db = await PGlite.create()
  const socket = new PGLiteSocketServer({ db, port: dbPort, host, maxConnections: 4 })
  const outbox = []
  const prompts = []
  const provider = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/pdf-renderer.html') {
      res.setHeader('content-type', 'text/html')
      return res.end('<!doctype html><body><script src="/assets/legacy-renderer.js"></script></body>')
    }
    if (req.method === 'GET' && req.url === '/assets/legacy-renderer.js') {
      res.setHeader('content-type', 'text/javascript')
      return res.end('window.websyRenderPdfV1 = () => { document.body.textContent = "Legacy resume" }')
    }
    const chunks = []
    for await (const part of req) chunks.push(part)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    res.setHeader('content-type', 'application/json')
    if (req.url === '/emails') {
      outbox.push(body)
      res.end(JSON.stringify({ id: 'mail-fixture' }))
    } else {
      prompts.push(body)
      res.end(JSON.stringify({ choices: [{ message: { content: 'Fixture suggestion for review.' } }] }))
    }
  })
  let api
  try {
    const migrations = new URL('../prisma/migrations/', import.meta.url)
    const orderedMigrations = (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
    const [initialMigration, ...updates] = orderedMigrations
    await db.exec(await readFile(new URL(`${initialMigration.name}/migration.sql`, migrations), 'utf8'))
    await db.exec(`
      INSERT INTO "User" ("id", "name", "email", "password")
      VALUES ('old-user', 'Existing Account', 'existing@example.com', 'unused-fixture-value');
      INSERT INTO "Resume" ("id", "userId", "title", "template", "data", "updatedAt")
      VALUES ('old-resume', 'old-user', 'Existing Resume', 'Bronzor',
        '{"summary":"Keep this content","design":{"paperSize":"Letter","accentColor":"#38583d"}}', CURRENT_TIMESTAMP);
      INSERT INTO "Application" ("id", "userId", "resumeId", "company", "role", "status", "notes", "updatedAt")
      VALUES ('old-application', 'old-user', 'old-resume', 'Old Studio', 'Designer', 'applied', 'Keep this note', CURRENT_TIMESTAMP);
    `)
    for (const item of updates) {
      await db.exec(await readFile(new URL(`${item.name}/migration.sql`, migrations), 'utf8'))
    }
    const migrated = await db.query(`
      SELECT u."name", u."preferences", r."template", r."data", a."notes", a."status"
      FROM "User" u JOIN "Resume" r ON r."userId" = u."id" JOIN "Application" a ON a."resumeId" = r."id"
      WHERE u."id" = 'old-user'
    `)
    assert.deepEqual(migrated.rows, [{
      name: 'Existing Account', preferences: {}, template: 'Bronzor',
      data: { summary: 'Keep this content', design: { paperSize: 'Letter', accentColor: '#38583d' } },
      notes: 'Keep this note', status: 'applied',
    }])
    assert.equal(await fetch(base + '/health').then(() => true, () => false), false, 'Fixture API port must be unused.')
    await socket.start()
    provider.listen(0, host)
    await once(provider, 'listening')
    const providerUrl = `http://${host}:${provider.address().port}`
    const apiOptions = {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, NODE_ENV: 'test', PORT: String(port), CLIENT_URL: 'http://127.0.0.1:4173',
        JWT_SECRET: 'fixture-signing-key-local-integration-only',
        DATABASE_URL: `postgresql://fixture:fixture@${host}:${dbPort}/postgres`,
        PDF_RENDERER_ORIGIN: 'http://127.0.0.1:4173',
        PDF_CHROMIUM_EXECUTABLE: process.env.WEBSY_BROWSER_EXECUTABLE || '',
        EMAIL_API_URL: providerUrl + '/emails', EMAIL_API_KEY: 'local-email-fixture', EMAIL_FROM: 'Websy <fixture@example.com>',
        ACCOUNT_LINK_ORIGIN: 'http://127.0.0.1:4173', SESSION_COOKIE_ENABLED: 'true', SESSION_COOKIE_SAMESITE: 'lax',
        AI_API_URL: providerUrl + '/assistant', AI_API_KEY: 'local-assistant-fixture', AI_MODEL: 'fixture-model', AI_PROVIDER_LABEL: 'Local test provider',
      },
    }
    api = spawn(process.env.WEBSY_TEST_NODE || process.execPath, ['dist/src/index.js'], apiOptions)
    let apiOutput = ''
    const collect = chunk => { apiOutput += chunk }
    api.stdout.on('data', collect)
    api.stderr.on('data', collect)
    async function waitForApi() {
      for (let i = 0; i < 240; i++) {
        if (await fetch(base + '/health').then(response => response.ok, () => false)) return
        if (api.exitCode !== null) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      assert.fail('Fixture API failed to start. ' + apiOutput.slice(-3000))
    }
    await waitForApi()
    const request = async (path, status, { method = 'GET', token, body, headers } = {}) => {
      const response = await fetch(base + path, {
        method,
        headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const json = response.status === 204 ? undefined : await response.json()
      assert.equal(response.status, status, JSON.stringify(json))
      return { response, json }
    }
    const assertPublicUser = user => assert.deepEqual(Object.keys(user).sort(),
      ['createdAt', 'email', 'emailVerifiedAt', 'id', 'name', 'preferences', 'username'])
    const signup = index => request('/api/auth/signup', 201, {
      method: 'POST',
      body: { name: 'Fixture User', username: `fixture-${index}`, email: `fixture-${index}@example.com`, password: 'fixture-password-only' },
    }).then(result => {
      assertPublicUser(result.json.user)
      return result.json.token
    })
    const [owner, other] = await Promise.all([signup(1), signup(2)])
    const data = {
      personalInfo: { fullName: 'Candidate Fixture', email: 'private@example.com', phone: '+12345567890', location: 'Example City', account: 'ignored' },
      summary: 'Published summary',
      skills: ['Hidden skill'],
      hiddenSections: ['skills', 'custom:secret-section'],
      education: [{ id: 'internal-education-id', degree: 'Visible education' }],
      experience: [{ id: 'hidden-entry-id', hidden: true, role: 'Hidden work' }, { id: 'visible-entry-id', role: 'Visible work' }],
      customSections: [{ id: 'secret-section', title: 'Hidden section', items: [{ title: 'Secret' }] }],
      metadata: 'Not in the public schema',
      sectionOrder: ['skills', 'custom:secret-section', 'summary'],
    }
    const create = (token, title, data) => request('/api/resumes', 201, {
      method: 'POST', token, body: { title, template: 'Ditgar', data },
    }).then(result => result.json.resume)
    const resume = await create(owner, 'Dashboard 00', data)
    for (let index = 1; index <= 12; index++) await create(owner, `Dashboard ${String(index).padStart(2, '0')}`)
    await create(other, 'Dashboard hidden')
    const page = await request('/api/resumes?search=dashboard&sort=name_desc&limit=12&page=2', 200, { token: owner })
    assert.equal(page.json.pagination.total, 13)
    assert.deepEqual(page.json.resumes.map(item => item.id), [resume.id])
    const own = `/api/resumes/${resume.id}`
    await request(`${own}/duplicate`, 404, { method: 'POST', token: other })
    const duplicated = await request(`${own}/duplicate`, 201, { method: 'POST', token: owner })
    const sharing = `${own}/sharing`
    assert.equal((await request(sharing, 200, { token: owner })).json.share, null)
    await request(sharing, 401)
    for (const method of ['GET', 'PUT', 'DELETE']) {
      await request(sharing, 404, { method, token: other, ...(method === 'PUT' ? { body: { contactFields: [] } } : {}) })
    }
    await request(sharing, 400, { method: 'PUT', token: owner, body: { contactFields: ['privateKey'] } })
    const configure = (fields, regenerate = false) => request(sharing, 200, {
      method: 'PUT', token: owner, body: { contactFields: fields, regenerate },
    }).then(result => result.json.share.slug)
    const slug = await configure(['fullName'])
    assert.match(slug, /^[\w-]{43}$/)
    const publicPath = `/api/public/resumes/${slug}`
    const published = await request(publicPath, 200)
    assert.equal(published.response.headers.get('cache-control'), 'private, no-store')
    assert.match(published.response.headers.get('x-robots-tag'), /noindex/)
    assert.deepEqual(published.json.data.personalInfo, { fullName: 'Candidate Fixture' })
    assert.equal(published.json.data.summary, data.summary)
    assert.deepEqual(published.json.data.sectionOrder, ['summary'])
    assert.deepEqual(published.json.data.experience, [{ id: '2', role: 'Visible work', company: '', startDate: '', endDate: '', description: '', current: false }])
    for (const value of [resume.id, resume.title, 'Hidden skill', 'Hidden work', 'Hidden section', 'private@example.com', 'Not in the public schema']) {
      assert.equal(JSON.stringify(published.json).includes(value), false, 'Public response omits private records.')
    }
    assert.equal((await request(`/api/resumes/${duplicated.json.resume.id}/sharing`, 200, { token: owner })).json.share, null)
    assert.equal(await configure(['location']), slug)
    assert.deepEqual((await request(publicPath, 200)).json.data.personalInfo, { location: 'Example City' })
    const replacement = await configure([], true)
    assert.notEqual(replacement, slug)
    await request(publicPath, 404)
    await request(`/api/public/resumes/${replacement}`, 200)
    await request(sharing, 204, { method: 'DELETE', token: owner })
    await request(`/api/public/resumes/${replacement}`, 404)

    const versions = `${own}/versions`
    const checkpoint = await request(versions, 201, {
      method: 'POST', token: owner, body: { kind: 'checkpoint', name: 'Before application' },
    })
    const first = checkpoint.json.version.id
    assert.equal((await request(versions, 200, { token: owner })).json.versions[0].label, 'Before application')
    await request(versions, 204, { method: 'POST', token: owner, body: { kind: 'automatic' } })
    await request(versions, 404, { token: other })
    await request(`${versions}/${first}`, 404, { token: other })
    await request(`${versions}/${first}/restore`, 404, { method: 'POST', token: other })
    assert.equal((await request(`${versions}/${first}`, 200, { token: owner })).json.version.data.summary, 'Published summary')
    await request(own, 200, { method: 'PATCH', token: owner, body: { title: 'Revised document' } })
    const restored = await request(`${versions}/${first}/restore`, 200, { method: 'POST', token: owner })
    assert.equal(restored.json.resume.title, 'Dashboard 00')
    const saved = (await request(versions, 200, { token: owner })).json.versions.find(item => item.kind === 'pre-restore')
    assert.equal(saved.title, 'Revised document')
    assert.equal((await request(`${versions}/${saved.id}`, 200, { token: owner })).json.version.data.summary, 'Published summary')
    await request(`/api/resumes/${duplicated.json.resume.id}/versions/${first}`, 404, { token: owner })

    const jobs = '/api/applications'
    const letters = '/api/cover-letters'
    const job = (await request(jobs, 201, { method: 'POST', token: owner, body: {
      role: 'Frontend developer', company: 'Example Studio', status: 'saved', resumeId: resume.id,
      jobDescription: 'Build accessible applications.', jobUrl: 'https://example.com/jobs',
      salary: 'Negotiable', appliedOn: '2026-12-01', followUpOn: '2026-12-15',
    } })).json.application
    assert.equal(job.resume.id, resume.id)
    assert.equal(job.appliedOn.slice(0, 10), '2026-12-01')
    await request(jobs, 400, { method: 'POST', token: owner, body: { role: 'Bad date', company: 'Example', status: 'saved', appliedOn: '2026-02-31' } })
    await request(jobs, 404, { method: 'POST', token: other, body: { role: 'Other', company: 'Example', status: 'saved', resumeId: resume.id } })
    await request(letters, 404, { method: 'POST', token: other, body: { title: 'Other letter', applicationId: job.id } })
    const firstLetter = (await request(letters, 201, { method: 'POST', token: owner, body: {
      title: 'First letter', resumeId: resume.id, applicationId: job.id,
      data: { name: 'Letter Candidate', company: 'Example Studio', role: 'Frontend developer', body: 'Cover letter print fixture.' },
    } })).json.letter
    const letterPath = `${letters}/${firstLetter.id}`
    await request(letterPath, 404, { token: other })
    await request(letterPath + '/duplicate', 404, { method: 'POST', token: other })
    await request(letterPath + '/pdf', 404, { method: 'POST', token: other, body: {} })
    const copy = (await request(letterPath + '/duplicate', 201, { method: 'POST', token: owner })).json.letter
    assert.equal(copy.title, 'First letter (Copy)')
    const editing = `${jobs}/${job.id}`
    await request(editing, 404, { method: 'PATCH', token: other, body: { status: 'interviewing' } })
    const moved = (await request(editing, 200, { method: 'PATCH', token: owner, body: {
      status: 'interviewing', interviewOn: '2026-12-11', coverLetterIds: [firstLetter.id],
    } })).json.application
    assert.deepEqual(moved.coverLetters.map(item => item.id), [firstLetter.id])
    assert.equal((await request(`${letters}/${copy.id}`, 200, { token: owner })).json.letter.applicationId, null)
    const filtered = (await request(jobs + '?search=studio&status=interviewing&sort=follow_up', 200, { token: owner })).json
    assert.equal(filtered.total, 1)
    assert.equal(filtered.stats.interviewing, 1)
    assert.equal((await request(jobs, 200, { token: other })).json.total, 0)
    if (process.env.WEBSY_BROWSER_EXECUTABLE) {
      const pdfjs = await import(pathToFileURL(dependencies.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href)
      const { renderResumePdf } = await import('../dist/src/lib/pdfRenderer.js')
      const renderLegacy = kind => renderResumePdf({ title: 'Rollout fixture', template: 'Ditgar', data: {}, paperSize: 'A4', kind },
        new URL(providerUrl), AbortSignal.timeout(25_000))
      const browserOverride = process.env.PDF_CHROMIUM_EXECUTABLE
      process.env.PDF_CHROMIUM_EXECUTABLE = process.env.WEBSY_BROWSER_EXECUTABLE
      try {
        assert.equal((await renderLegacy()).subarray(0, 5).toString(), '%PDF-')
        await assert.rejects(renderLegacy('cover-letter'), /Cover letter PDF renderer unavailable/)
      } finally {
        if (browserOverride === undefined) delete process.env.PDF_CHROMIUM_EXECUTABLE
        else process.env.PDF_CHROMIUM_EXECUTABLE = browserOverride
      }
      for (const layout of ['classic', 'folio', 'column']) {
        await request(letterPath, 200, { method: 'PATCH', token: owner, body: { data: { ...firstLetter.data, layout } } })
        const pdf = await fetch(base + letterPath + '/pdf', {
          method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
          body: JSON.stringify({ paperSize: 'Letter' }),
        })
        assert.equal(pdf.status, 200, await pdf.clone().text().then(text => pdf.ok ? '' : text))
        const task = pdfjs.getDocument({ data: new Uint8Array(await pdf.arrayBuffer()), useSystemFonts: true })
        try {
          const document = await task.promise
          const sheet = await document.getPage(1)
          assert.match((await sheet.getTextContent()).items.map(item => item.str).join(' '), /Cover letter print fixture/)
        } finally { await task.destroy() }
      }
    }
    const achievements = '/api/career/achievements'
    const careerEntry = (await request(achievements, 201, { method: 'POST', token: owner, body: {
      title: 'Accessible forms', category: 'skill', content: 'Built forms with keyboard access.',
    } })).json.entry
    await request(achievements, 409, { method: 'POST', token: owner, body: {
      title: ' ACCESSIBLE   FORMS ', category: 'skill', content: 'Built forms with keyboard access.',
    } })
    assert.equal((await request(achievements + '?search=keyboard&category=skill', 200, { token: owner })).json.entries[0].id, careerEntry.id)
    assert.equal((await request(achievements, 200, { token: other })).json.entries.length, 0)
    await request(achievements + '/' + careerEntry.id, 404, { method: 'DELETE', token: other })
    const preparation = '/api/career/interviews'
    const fixturePlan = { title: 'Friday interview', applicationId: job.id, data: {
      notes: 'Review the posting.', checklist: ['role'],
      answers: [{ question: 'Tell me about a project.', situation: 'Limited time', task: 'Fix navigation', action: 'Ran a keyboard check', result: 'Users completed the signup' }],
    } }
    const plan = (await request(preparation, 201, { method: 'POST', token: owner, body: fixturePlan })).json.plan
    await request(preparation, 404, { method: 'POST', token: other, body: fixturePlan })
    await request(preparation + '/' + plan.id, 404, { token: other })
    await request(preparation + '/' + plan.id, 200, { method: 'PATCH', token: owner, body: { ...fixturePlan, title: 'Second interview' } })
    assert.deepEqual((await request(preparation + '/' + plan.id, 200, { token: owner })).json.plan.data, fixturePlan.data)
    await request(editing, 404, { method: 'DELETE', token: other })
    await request(editing, 204, { method: 'DELETE', token: owner })
    assert.equal((await request(letterPath, 200, { token: owner })).json.letter.applicationId, null)
    assert.equal((await request(preparation + '/' + plan.id, 200, { token: owner })).json.plan.applicationId, null)
    await request(letterPath, 204, { method: 'DELETE', token: owner })

    const account = '/api/account'
    const assistant = '/api/assistant'
    assert.equal((await request(assistant + '/availability', 200, { token: owner })).json.available, true)
    await request(assistant + '/suggest', 400, { method: 'POST', token: owner, body: { task: 'grammar', content: 'My example paragraph.', consent: false } })
    assert.equal(prompts.length, 0)
    const suggestion = await request(assistant + '/suggest', 200, { method: 'POST', token: owner, body: { task: 'grammar', content: 'My example paragraph.', consent: true } })
    assert.equal(suggestion.json.suggestion, 'Fixture suggestion for review.')
    assert.deepEqual(JSON.parse(prompts[0].messages[1].content), { content: 'My example paragraph.', context: '' })
    assertPublicUser((await request('/api/auth/me', 200, { token: owner })).json.user)
    assertPublicUser((await request(account, 200, { token: owner })).json.user)
    assert.equal((await request(account + '/sessions', 200, { token: owner })).json.sessions[0].current, true)
    const currentPrivacySlug = await configure(['fullName'])
    const settings = { theme: 'dark', defaultTemplate: 'Ditgar', paperSize: 'A4', allowPublicSharing: false }
    const updatedProfile = (await request(account, 200, { method: 'PATCH', token: owner, body: { name: 'Updated Fixture', preferences: settings } })).json.user
    assertPublicUser(updatedProfile)
    assert.equal(updatedProfile.preferences.theme, 'dark')
    await request(`/api/public/resumes/${currentPrivacySlug}`, 404)
    await request(sharing, 403, { method: 'PUT', token: owner, body: { contactFields: [] } })
    const exported = (await request(account + '/export', 200, { token: owner })).json
    assert.ok(exported.resumes.some(item => item.id === resume.id))
    assertPublicUser(exported.profile)
    assert.equal(JSON.stringify(exported).includes('fixture-2@example.com'), false)

    async function linkFor(subject, recipient) {
      for (let attempt = 0; attempt < 80; attempt++) {
        const delivered = outbox.find(item => item.subject === subject && item.to.includes(recipient))
        if (delivered) return /#token=([A-Za-z0-9_-]{43})/.exec(delivered.text)?.[1]
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error('The local email provider did not receive the expected message.')
    }
    const address = 'fixture-1@example.com'
    const verify = await linkFor('Verify your Websy Resume email address', address)
    await request(account + '/verify-email', 204, { method: 'POST', body: { token: verify } })
    await request(account + '/verify-email', 400, { method: 'POST', body: { token: verify } })
    assert.ok((await request(account, 200, { token: owner })).json.user.emailVerifiedAt)
    const resetRequest = email => request(account + '/forgot-password', 202, { method: 'POST', body: { email } })
    assert.deepEqual((await resetRequest(address)).json, (await resetRequest('unknown@example.com')).json)
    const reset = await linkFor('Reset your Websy Resume password', address)
    const newPassword = 'new-local-fixture-password'
    await request(account + '/reset-password', 204, { method: 'POST', body: { token: reset, password: newPassword } })
    await request(account + '/reset-password', 400, { method: 'POST', body: { token: reset, password: newPassword } })
    await request('/api/auth/me', 401, { token: owner })
    const cookieHeaders = { origin: 'http://127.0.0.1:4173', 'x-websy-client': 'cookie' }
    const cookieLogin = await request('/api/auth/login', 200, { method: 'POST', body: { email: address, password: newPassword }, headers: cookieHeaders })
    assert.equal(cookieLogin.json.cookieSession, true)
    assert.equal(Object.hasOwn(cookieLogin.json, 'token'), false)
    assertPublicUser(cookieLogin.json.user)
    const issued = cookieLogin.response.headers.get('set-cookie')
    assert.match(issued, /HttpOnly/)
    const cookie = issued.split(';')[0]
    await request('/api/auth/me', 200, { headers: { cookie } })
    await request(account, 403, { method: 'PATCH', headers: { cookie }, body: { name: 'Fixture' } })
    await request('/api/auth/logout', 204, { method: 'POST', headers: { ...cookieHeaders, cookie } })
    await request('/api/auth/me', 401, { headers: { cookie } })
    const bearerLogin = (await request('/api/auth/login', 200, { method: 'POST', body: { email: address, password: newPassword } })).json
    assertPublicUser(bearerLogin.user)
    const fresh = bearerLogin.token
    await request(account, 403, { method: 'DELETE', token: fresh, body: { currentPassword: 'wrong', confirmation: 'DELETE' } })
    await request(account, 204, { method: 'DELETE', token: fresh, body: { currentPassword: newPassword, confirmation: 'DELETE' } })
    await request('/api/auth/me', 401, { token: fresh })
    await request('/api/auth/me', 200, { token: other })

    const firstProcessStopped = once(api, 'exit')
    api.kill()
    await firstProcessStopped
    for (const secret of [owner, other, fresh, cookie, verify, reset, newPassword, 'fixture-password-only']) {
      assert.equal(apiOutput.includes(secret), false, 'Application logs omit fixture credentials.')
    }
    assert.equal(/\$2[aby]\$\d{2}\$[./0-9A-Za-z]{53}/.test(apiOutput), false, 'Application logs omit bcrypt hashes.')

    apiOutput = ''
    api = spawn(process.env.WEBSY_TEST_NODE || process.execPath, ['dist/src/index.js'], {
      ...apiOptions, env: { ...apiOptions.env, EMAIL_API_KEY: '', AI_API_KEY: '' },
    })
    api.stdout.on('data', collect)
    api.stderr.on('data', collect)
    await waitForApi()
    assert.equal((await request(account, 200, { token: other })).json.emailAvailable, false)
    await request(account + '/forgot-password', 503, { method: 'POST', body: { email: address } })
    assert.deepEqual((await request(assistant + '/availability', 200, { token: other })).json, { available: false, provider: null })
    await request(assistant + '/suggest', 503, { method: 'POST', token: other, body: { task: 'grammar', content: 'My example paragraph.', consent: true } })
  } finally {
    if (api && api.exitCode === null) {
      const stopped = once(api, 'exit')
      api.kill()
      await stopped
    }
    await socket.stop().catch(() => {})
    await db.close()
    provider.closeAllConnections()
    await new Promise(resolve => provider.close(resolve))
  }
})
