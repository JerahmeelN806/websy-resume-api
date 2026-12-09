# Websy Resume API

Express 5 and TypeScript serve the React client. Prisma connects to PostgreSQL.
The Docker image builds with Node.js 22 and includes the Chromium executable
used for document exports.

## Local development

Use a disposable PostgreSQL database and copy the variable names from
`.env.example` into local configuration. Set `DATABASE_URL`, `JWT_SECRET`,
`CLIENT_URL` and `PDF_RENDERER_ORIGIN`. The renderer origin should serve a
production client build and end at the host, with no path or redirect.

```sh
npm ci
npx prisma migrate deploy
npm run dev
```

`POST /api/resumes/:id/pdf` and `POST /api/cover-letters/:id/pdf` share a
bounded Chromium renderer. Both endpoints validate document ownership before
rendering. The browser receives document data in memory and can request only
the trusted renderer entry and its static script, stylesheet and font assets.

## API groups

| Endpoint | Operations |
| --- | --- |
| `/api/auth` | Signup, login, current user, logout |
| `/api/resumes` | CRUD, title search, sorting, pagination, duplication, PDF |
| `/api/resumes/:id/sharing` | Read, enable, change visible contact fields, rotate, revoke |
| `/api/public/resumes/:slug` | Read the public document and selected contact fields |
| `/api/resumes/:id/versions` | List, save checkpoint, preview, restore |
| `/api/cover-letters` | CRUD, search, duplicate, document links, PDF |
| `/api/applications` | CRUD, status updates, filter, sorting, statistics, links |
| `/api/career/achievements` | CRUD, category filter, text search |
| `/api/career/interviews` | CRUD for plans, notes, checklists and STAR answers |
| `/api/assistant` | Availability and consent-based writing suggestions |
| `/api/account` | Profile, preferences, password, recovery, email verification, sessions, export, deletion |

## Optional services

- Set `AI_API_URL` to a full HTTPS endpoint that supports the chat-completions
  request format, and set `AI_API_KEY`, `AI_MODEL` and optionally
  `AI_PROVIDER_LABEL`. Prompts go to that provider only after user consent.
  Limits are per API process and per account.
- For transactional email, set `EMAIL_API_KEY`, `EMAIL_FROM` and
  `ACCOUNT_LINK_ORIGIN`. The origin must also appear in `CLIENT_URL`.
  The default provider is the Resend send-email endpoint. `EMAIL_API_URL`
  can select a compatible provider. Use a verified sender with production
  credentials. Password-reset links expire in 30 minutes and verification
  links in 24 hours.
- The current bearer-token integration is the default. Set
  `SESSION_COOKIE_ENABLED=true` and the client’s `VITE_COOKIE_SESSION=true`
  only after testing the hosted browser paths. The API requires an allowed
  Origin and a Websy request header for cookie-authenticated mutations.
  Production cookies use Secure and HttpOnly. `SESSION_COOKIE_SAMESITE=lax`
  suits same-site hosting. A cross-site deployment can use
  `SESSION_COOKIE_SAMESITE=none` if its browser policy permits those cookies.
  The server can revoke new sessions. Legacy bearer tokens expire under their
  original rules and are invalidated on password changes.

## Testing

```sh
npm run build
npx prisma validate
npm run test:pdf
npm test
```

The integration suite uses a disposable PGlite database served on loopback.
Install `@electric-sql/pglite` and `@electric-sql/pglite-socket` in a separate
fixture directory and set `WEBSY_TEST_PACKAGE` to that directory. The test
applies every migration before exercising authenticated and public routes.
Email and assistant requests go to a local fixture server. For actual cover
letter PDF checks, also provide `WEBSY_BROWSER_EXECUTABLE`, install
`pdfjs-dist` in the fixture directory and serve the built client locally
at `http://127.0.0.1:4173`. The fixture overrides the database and provider
configuration and needs no production credentials.

To check the production dependency set on its own, use
`npm ci --omit=dev --omit=optional --ignore-scripts` in a disposable directory
with the API manifests, copy the compiled `dist` there, and set
`WEBSY_TEST_RUNTIME` to that directory while running the integration suite.
The Docker image uses the same omission flags after Prisma generation.
The Prisma CLI's transitive Effect advisory remains in the development
toolchain. The generated PostgreSQL runtime omits that package.

## Existing deployment

The client remains on the existing Vercel project and the API on the existing
Render service. Keep configured environment variables and URLs. Confirm the
API image starts with Node.js 22 and the real Chrome runtime before rollout.

The sharing, version history, cover letter, application details, career, and
account security migrations are additive. Rehearse them on a copy of the
database and take a verified backup or snapshot through the existing database
provider. Schedule the production migration and run `npx prisma migrate deploy`
against the authorized production database from a checkout with the locked
development dependencies installed before deploying the new API. The running
container only needs the generated Prisma client.
Deploy the client before using the new cover-letter renderer. Verify login,
resume ownership, PDF output, sharing revocation, and provider settings after
deployment. If an API rollback is required, redeploy the prior application
revision and leave the additive schema in place.
