TypeScript [Hono](https://hono.dev) server (Node) for the writing-tools add-in.

**Central concept**: LLM helps thinking and reflection instead of replacing writing.

Since the LLM prompting moved to the frontend (ai-sdk), this backend is intentionally
thin: it proxies OpenAI requests with the server-held API key and writes study logs.

`npm` package manager. Node 24.

## Aspects

- **Database** (`src/db.ts`): one SQLite file — `<DATA_DIR>/app.db` — on one shared
  connection, holding Better Auth's tables *and* ours. Better Auth manages its own
  schema (it introspects); our tables are versioned with `PRAGMA user_version` steps in
  `MIGRATIONS`. **To change our schema, append a step — never edit an existing one**
  (deployed DBs have already run it and will skip it forever). `src/migrate.ts` applies
  both schemas and is the deploy-time entrypoint (k8s initContainer). A pre-existing
  `auth.db` (the old name, when Better Auth was the only tenant) is renamed to `app.db`
  on first open, siblings included.
- **OpenAI proxy** (`src/openaiProxy.ts`): `POST /api/openai/chat/completions` and
  `/api/openai/responses` inject a server-held API key and relay the upstream response
  through unchanged (`stream:true` piped as SSE, everything else buffered). The
  frontend's ai-sdk client builds the prompts and points at this route, sending the
  session token as its bearer. `attributeRequest` decides **which key pays**, and the
  usage bucket always names the key that was charged so the summary reconciles against
  the right invoice: a session → `OPENAI_API_KEY`, metered to that user; no session →
  `OPENAI_DEMO_API_KEY` (the capped Thoughtful-demo project), metered to `demo` — this
  is how demo mode and the pre-sign-in editor work; no session and no demo key → 401 if
  auth is on (fail closed), else the main key metered to `anonymous` (local dev). An
  empty-bodied upstream 200 is rejected as a 502 (undici h2 transport failures on Node
  26 otherwise surface as silent empty 200s — see the comment in `openaiProxy.ts`; run
  Node 24 LTS).
- **Usage metering** (`src/usage.ts`, `src/pricing.ts`): every proxied model request
  writes a content-free row (user, `client_id`, model, token counts, status) to the
  `llm_usage` table. `client_id` attributes the request to the tool that made it (a
  registered tool's id, or null for the first-party add-in) — the billing/provenance
  counterpart of the same field on study logs. Streaming responses are `tee()`d so usage can be read from the
  terminal SSE event — which is also why the proxy forces `stream_options.include_usage`
  on Chat Completions requests. Metering sits *outside* the consent levels in
  `consent.ts`: it's billing data, kept even at level `none`. `GET /api/usage_summary`
  (gated by `LOG_SECRET`) breaks spend down by user; dollars are computed at read time
  from the hand-maintained rate table in `pricing.ts`, so **an unlisted model reports
  `cost: null` until you add its rates**. The proxy refuses (400 `model_not_allowed`)
  any *requested* model with no rate, so spend through it can always be counted. For
  the same reason it refuses `service_tier` values priced above Standard (the table
  holds Standard rates) and Responses `background: true` (usage arrives later,
  unseen).
  GPT-5.6+ models also charge for cache writes, recorded in `cache_write_tokens`
  (and the `cache_write_30m_tokens` part; the rest is priced at the 12-hour rate).
  Account deletion anonymizes these rows rather than dropping them (see
  `anonymizeUserUsage`).
- **Spend caps** (`src/quota.ts`, see `docs/llm-quota.md`): per-user daily/weekly
  dollar caps (defaults $0.50 / $1.00, resetting 7am `QUOTA_TIMEZONE`, weekly on
  Mondays), checked by the proxy *before* each request. Over a cap the proxy swaps
  the request's model for `FALLBACK_MODEL` (gpt-6-luna); at 3× it refuses with 429
  `quota_exceeded`. Admin overrides live in the `user_quota` table (hand-edited SQL;
  `exempt = 1` = no cap). Realtime voice is unmetered, so it's refused for every
  capped or demo user. Clients see percentages only, via `X-Writing-Tools-Quota` (+ `-Resets`) on
  proxy responses and `GET /api/me/quota`, never dollars.
- **Logging** (`src/logging.ts`): structured JSONL to `backend/logs/<username>.jsonl`,
  same shape/location the Python backend used. `validateUsername` is the
  path-traversal guard. `/api/log` keeps only the consent buckets
  (`usage` / `ai_output` / `document`, `src/consent.ts`) the user's level
  allows; anything outside a bucket, and any nested value in `usage`, is
  dropped at every level and its name listed in `extra_data.unclassified_keys`.
  Log-viewer endpoints (`/api/logs_poll`, `/api/download_logs`) are gated by
  `LOG_SECRET`.
- **Frontend serving** (`src/static.ts`): in the production single-container image
  the backend also serves the built frontend (`frontend/dist`, copied to `./public`
  by the repo-root `Dockerfile`). `serveFrontend` registers a catch-all GET *after*
  every `/api/*` route so the API always wins; it's a no-op in local dev, where the
  static root doesn't exist. Cache rules: `no-store` for `.html`/`manifest.xml`
  (they reference content-hashed bundles by name), `immutable` for hashed assets.
- **Telemetry** (`src/posthog.ts`): optional PostHog error capture; a no-op when
  `POSTHOG_PROJECT_TOKEN` is unset. **Nothing here may be awaited on the request
  path.** `posthogMiddleware` used to `await posthog.flush()` after every request;
  `flush()` rejects on any non-2xx, so when the ingestion host started returning 526
  every request 500'd (and, because flushes serialize, hung) — health probe included,
  which failed a deploy. Ingestion is now left to posthog-node's background batching,
  with retries/timeouts capped so a dead host costs seconds rather than ~49s; the tail
  is drained by `shutdownPosthog()` on SIGTERM. `/api/ping` is deliberately not
  captured. `POSTHOG_HOST` defaults to PostHog US **directly** — the
  `e.thoughtful-ai.com` reverse proxy is for the browser SDK (ad blockers) and only
  adds a failure mode server-side. `deletePosthogPerson` (used by both erasure paths)
  hits the PostHog *management* API and needs `POSTHOG_PERSONAL_API_KEY` +
  `POSTHOG_PROJECT_ID`; without them it warns and no-ops.
- **Tool launcher** (`src/toolGrants.ts`): the handoff grant flow for launching
  external writing tools from the sidebar (see `docs/tool-launcher-plan.md`, Phase 1).
  The signed-in taskpane mints a single-use, short-TTL grant (`POST /api/handoff`)
  carrying the user, the tool's `client_id`, requested scopes, and an optional
  read-only document snapshot; the tool — on its own foreign origin — swaps the
  grant_id for a `wtk_`-prefixed bearer token (`POST /api/handoff/exchange`). That
  token is our own credential (a `tool_grant` row, not a Better Auth session):
  `app.ts` `resolveUser` recognizes the `wtk_` prefix and resolves it here, so the
  tool's proxy/log calls run under the user's account, attributed to the tool.
  `GET /api/handoff/doc` re-fetches the snapshot (gated by `doc:read`);
  `POST /api/handoff/revoke` disconnects a token. Scope enforcement beyond the doc
  re-fetch is deferred (Phase 3).
- **Auth** (`src/auth.ts`): Better Auth (Google sign-in + device-code flow for the
  add-in), on the shared `app.db`, enabled by `BETTER_AUTH_ENABLED=true`. Carries the
  user's `loggingConsent` level as a user field; `beforeDelete` purges study logs and
  anonymizes usage rows.

## Commands

- `npm run dev` — watch-mode server (`tsx`). Defaults to port 8000 to match the
  webpack dev-server proxy; Docker sets `PORT=5000`.
- `npm test` — Vitest unit tests (`src/**/*.test.ts`).
- `npm run build` — `tsc` → `dist/`. `npm start` runs the built server.
- `npm run migrate` — apply database migrations (`src/migrate.ts`) to `DATA_DIR`.
  Safe to rerun; only missing migrations are applied.

## Env vars

`OPENAI_API_KEY` (required to proxy), `OPENAI_DEMO_API_KEY` (Thoughtful-demo project;
pays for sessionless requests — without it they're refused wherever auth is on),
`LOG_SECRET` (required for log-viewer + `/api/usage_summary`), `DATA_DIR` (root for
`app.db` + `logs/`), `PORT`, `DEBUG`, `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST`,
`POSTHOG_PERSONAL_API_KEY` + `POSTHOG_PROJECT_ID` (management API — needed for
"delete my data" to purge a user's PostHog person; unset => that step no-ops), `LOG_DIR`
(overrides just the logs subdir), `QUOTA_TIMEZONE` (spend-cap reset zone;
default `America/Detroit`). Auth: `BETTER_AUTH_ENABLED`, `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `MINDMAP_OAUTH_CLIENT_ID`, and
`MINDMAP_OAUTH_REDIRECT_URIS`. For local dev, run `python scripts/get_env.py` to generate
`backend/.env`; it prompts for `OPENAI_DEMO_API_KEY` too and defaults it to the main key,
since an unset demo key makes every demo/anonymous request 401 once auth is enabled.

## Analysis tooling

Python log-analysis scripts live in `scripts/` (root `pyproject.toml`). They read the
JSONL logs this server writes and are unaffected by the backend language.
