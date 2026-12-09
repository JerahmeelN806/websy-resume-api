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
Render service. Keep the PostgreSQL database, GitHub repositories, canonical
URLs and existing secrets. Verify the linked branches and auto-deploy settings
in [Render](https://render.com/docs/deploys) and [Vercel](https://vercel.com/docs/git).
GitHub reports two Vercel project checks on the client main branch. Confirm
which project serves the canonical URL before releasing.

### Release configuration

| Service | Variables and checks |
| --- | --- |
| Render API | `DATABASE_URL`, `JWT_SECRET` (32 or more characters), `CLIENT_URL` (comma-separated exact origins), and Render-managed `PORT`. Preserve the signing secret through deployment for existing bearer sessions. |
| Vercel client | `VITE_API_URL` is the production API origin and is embedded at build time. Keep bearer mode for this rollout. If already using cookies, verify `VITE_COOKIE_SESSION`, `SESSION_COOKIE_ENABLED`, `SESSION_COOKIE_SAMESITE`, HTTPS, the exact CORS origin and the `X-Websy-Client` header. |
| Document export | `PDF_RENDERER_ORIGIN` is the canonical HTTPS client origin. `/pdf-renderer.html` and its `/assets/` must be reachable by Render without redirects or deployment authentication. The Dockerfile installs Chromium. Set `PDF_CHROMIUM_EXECUTABLE` only for an externally supplied compatible browser. |
| Public sharing | Uses the canonical client `/shared/:slug` route, the public API endpoint and the same `VITE_API_URL` and `CLIENT_URL` configuration. The new Vercel config sets noindex, no-referrer and no-store headers on links. |
| Email (optional) | `EMAIL_API_KEY`, `EMAIL_FROM`, `ACCOUNT_LINK_ORIGIN`, and `EMAIL_API_URL` for a compatible provider other than the default. The verified sender and the allowlisted HTTPS account-link origin are required for recovery and verification. |
| Writing assistant (optional) | `AI_API_URL`, `AI_API_KEY`, `AI_MODEL` and optionally `AI_PROVIDER_LABEL`. Without valid configuration, availability is false and suggestion requests return 503. |

Without email configuration, sign-in and account settings remain available.
Recovery and verification show an explicit unavailable state. Production
environment values, sender verification and provider access must be checked in
the existing projects. Keep keys and database credentials in the respective
secret stores.

### Migration and deployment order

| Order | Migration | Schema change |
| --- | --- | --- |
| 1 | `20261208000000_resume_shares` | Shares with a unique slug and a foreign key to resumes. |
| 2 | `20261208010000_resume_history` | Version rows and lookup indexes. |
| 3 | `20261208020000_cover_letters` | Documents with owner and optional resume and application relationships. |
| 4 | `20261208030000_application_details` | Six nullable columns and an owner/status index for applications. |
| 5 | `20261208040000_career_workspace` | Achievements and interview plans, indexes and foreign keys. |
| 6 | `20261208050000_account_security` | Nullable verification/password-change timestamps, preferences defaulting to `{}`, and session and account-token tables. |

The SQL adds tables, columns, indexes and constraints. It contains no data
rewrite statements and leaves stored resume names, templates and design JSON in
place. A disposable PostgreSQL-compatible PGlite fixture started with legacy
account, resume and application records. `prisma migrate deploy` applied all
six migrations in order, `prisma migrate status` reported up to date, and a
second deploy had no pending migrations. The seeded relationships, template
and design settings were preserved. Rehearse on a restored copy of
production before the window to check real row counts, data distribution, index
build time and locks.

1. Confirm the exact Render and Vercel live revisions, target branch settings,
   environment configuration and access to the existing PostgreSQL database.
   Record the current app revisions and verify backup and restore access. Use a
   managed PostgreSQL snapshot or an encrypted `pg_dump` custom-format archive.
   Restore it to an isolated database and record the backup ID/time, schema
   migration state, and legacy counts and relationships for `User`, `Resume`
   and `Application`. Compare saved template and design configuration there.
   Schedule the release with the existing service owners.
2. After release authorization and backup verification, run from a clean API
   release checkout with Node.js 22. Load `DATABASE_URL` from the production
   secret store and verify its target using the database dashboard. Expect the
   six pending migrations before deployment and none afterward. Prisma status
   exits nonzero while migrations are pending, so inspect that result before
   continuing. Stop on schema drift, unexpected history, connection failure
   or migration error.

   ```sh
   git fetch origin main release/career-workspaces-2026-12-09
   git switch --detach origin/release/career-workspaces-2026-12-09
   git rev-parse HEAD
   npm ci
   npx prisma migrate status
   npx prisma migrate deploy
   npx prisma migrate status
   ```

3. Once schema changes are verified, fast-forward API `main` from that checkout
   with `git push origin HEAD:refs/heads/main` if branch rules permit. Otherwise
   use the existing protected PR workflow and verify the deployed tree against
   the reviewed release. Render may deploy on merge. If auto-deploy is off, use
   **Deploy latest commit** on the existing Render service. The Docker image
   generates Prisma and starts the app. Migration is a separate step.
4. Wait for the expected Render revision and `GET /health` success. Check CORS,
   a controlled test account, authenticated resume listing and a real PDF from
   the currently live client. The health route checks process readiness. The
   authenticated requests confirm database and renderer compatibility. The API
   accepts the old resume renderer and rejects cover-letter PDFs until the
   updated renderer is available.
5. From a clean client release checkout, run the following after the backend
   checks pass. Use the existing protected PR workflow if required. Verify the
   production deployment uses the intended Vercel project and release revision.

   ```sh
   git fetch origin main release/career-workspaces-2026-12-09
   git switch --detach origin/release/career-workspaces-2026-12-09
   git rev-parse HEAD
   git push origin HEAD:refs/heads/main
   ```

6. Using authorized synthetic accounts and documents, check desktop and mobile
   landing motion, registration, login, dashboard, creation, editing/autosave,
   template switching, PDF output, sharing and revocation, history and restore,
   cover letters and PDF content, tracking, and settings. Verify email reset and
   verification delivery and a consented AI suggestion only if the respective
   providers are configured. Review production error and latency metrics.

### Authentication response exposure

API main revision `9cc8f61` returned a full user record, including a bcrypt
password hash, in successful signup, login and current-user responses. Confirm
the live revision and time range in Render's deploy history. Public GitHub
metadata did not identify the running Render revision. Scope the historical
exposure as potentially live until the deployed build is confirmed. Source
review establishes the response exposure for the account associated with each
request. It establishes neither plaintext-password disclosure nor broad access
to other users' records.

The candidate uses explicit profile selection, strips the hash used for
credential checking before serializing the response, and sets private,
no-store headers. Application error logging uses fixed messages or Prisma
error codes. This closes the response path in the candidate. Review exposure
separately by checking authorized ingress logs, client telemetry, error capture,
caches and recorded response bodies for affected request paths and date ranges.
Restrict any affected material and retain only the evidence required by the
incident process. Determine whether affected accounts need password resets,
session revocation or notification based on that review. Review signing-key
rotation separately if there is evidence of token or key exposure.

### Rollback

Stop forward deployment if a gate fails. For a client regression, promote the
recorded prior Vercel deployment. The API still supports old resume PDF clients.
Keep the additive PostgreSQL schema in place. If the API needs rollback,
redeploy a verified revision with the auth response fix or deploy a forward fix.
If the only prior API revision has the hash exposure, contain the affected
routes while restoring service. Keep automatic deployments from overriding the
selected revision. If a migration fails, record Prisma's migration status and
review the applied statements before any recovery action. Database restoration
requires a verified backup and separate authorization because writes made after
the snapshot may need reconciliation.
