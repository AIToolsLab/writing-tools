# Health monitoring

`GET /api/health` (backend, `src/health.ts`) is meant for an external status monitor.
It returns **200** when everything passes and **503** when something needs a person.
The JSON body says what failed:

```json
{
  "status": "fail",
  "failing": ["openai_demo"],
  "checks": {
    "openai_main":  { "ok": true, "last10m": { "failures": 0, "successes": 42 } },
    "openai_demo":  { "ok": false, "reason": "quota_exhausted", "since": "2026-12-03T14:02:11Z" },
    "storage":      { "ok": true, "freeMb": 61217 },
    "database":     { "ok": true },
    "server_errors":{ "ok": true, "last10m": { "errors": 0, "requests": 310 } }
  },
  "gitCommit": "abc123"
}
```

## Setting up the monitor

- Point it at `https://app.thoughtful-ai.com/api/health` and alert on non-2xx.
- Keep the existing `/` check too: `/api/health` proves the server is up, but not
  that the built frontend is being served.
- Set the monitor to alert after **2 consecutive failures**. That's where blips like a
  container restart belong, and the endpoint already filters transient errors itself.

## What each check means

| Check | Fails when | Clears when |
|---|---|---|
| `openai_main` / `openai_demo` | `key_rejected` (OpenAI 401: revoked, deleted or wrong key), `forbidden` (403), `quota_exhausted` (429 `insufficient_quota`: out of credit or a project budget cap). One occurrence is enough. `not_configured` if `OPENAI_API_KEY` is unset. | A request on that key succeeds |
| | `sustained_errors`: in the last 10 minutes, ≥ 5 rate limits/5xx/network failures that make up ≥ 50% of calls | The rate drops |
| `storage` | Data dir (or `LOG_DIR`) not writable, or < 1 GiB free | Fixed |
| `database` | `SELECT 1` on `app.db` fails | Fixed |
| `server_errors` | ≥ 5 of our own 5xx responses in 10 minutes, making up ≥ 10% of requests (any route) | The rate drops |

An unset `OPENAI_DEMO_API_KEY` is reported (`configured: false`) but doesn't fail.
That setup is supported: sessionless traffic is refused instead.

## How a key problem is detected

- **Real traffic**: every response from OpenAI on the proxy and realtime routes is
  classified. That's the only way to see quota exhaustion for free.
- **Background probe**, every 15 minutes and at startup: `GET /v1/models` with each
  key (free). That catches a revoked key even with no traffic. Only a 401 with
  `invalid_api_key` counts: a restricted key without the models-read permission
  also gets a 401 there but works fine for generation.
- **While a key is flagged `quota_exhausted`**, the probe also sends one minimal
  `gpt-6-luna` request. It's refused (free) until billing is fixed, then succeeds
  once and clears the flag. Without it, the alert would stay on after you fixed
  billing, until a user next made a request. That request is metered under the
  user `healthcheck`, so `/api/usage_summary` still reconciles.

## Limits

- **Quota exhaustion during a quiet period shows up only after the first user hits it.**
  The only free signal is a failed request. Prevention belongs on OpenAI's side:
  billing alerts and auto-recharge on the org, and budget alerts on the demo project.
- State is kept in memory. A restart forgets a `quota_exhausted` flag until the next
  failing request. The startup probe re-checks for rejected keys.
- The thresholds are constants in `src/health.ts`, not env vars.
- The experiment app (`experiment/`) isn't covered.
- The body is public. It holds reason codes and counts, never upstream error messages
  (a 401's message includes part of the key).
