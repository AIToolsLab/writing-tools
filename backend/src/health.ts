/**
 * Health signals for an external status monitor (see docs/health-monitoring.md).
 *
 * `GET /api/health` answers 200 when every check passes and 503 when any fails,
 * so a monitor that only looks at the status code still alerts. The body names
 * the failing checks with short reason codes — never upstream error messages,
 * which for a bad key echo part of the key.
 *
 * Two kinds of signal:
 *   - Persistent problems with an OpenAI key (rejected, out of quota, forbidden).
 *     One occurrence is enough, because retrying won't fix it. The flag holds
 *     until a request on that key succeeds, so it survives quiet periods.
 *   - Transient errors (upstream 429 rate limits, 5xx, network failures, and our
 *     own 5xx responses). One is noise; only a sustained rate in the window fails.
 *
 * Evidence comes from real traffic first. A background probe (startHealthProbes)
 * adds a free key check (GET /v1/models) so a revoked key is caught even with no
 * traffic, and — only while a key is flagged out of quota — a minimal paid
 * request, so the flag clears once billing is fixed rather than waiting for the
 * next user to try.
 *
 * State is in-process memory: a restart clears it, and the startup probe
 * re-detects what it can.
 */
import { accessSync, constants, statfsSync } from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import {
	dataDir,
	gitCommit,
	openaiApiKey,
	openaiDemoApiKey,
} from './config.js';
import { db } from './db.js';
import { FALLBACK_MODEL } from './quota.js';
import { recordUsage } from './usage.js';

export const HEALTH_PATH = '/api/health';

/** Window for the transient-error rates. */
const WINDOW_MS = 10 * 60 * 1000;
/** Fewer failures than this in the window is never a failure, whatever the ratio. */
const MIN_FAILURES = 5;
/** OpenAI transient failures fail the check when at least this share of calls. */
const UPSTREAM_FAILURE_RATIO = 0.5;
/** Our own 5xx responses fail the check when at least this share of requests. */
const SERVER_ERROR_RATIO = 0.1;
/** Below this much free space on a data volume, the disk check fails. */
const MIN_FREE_BYTES = 1024 ** 3; // 1 GiB
const PROBE_INTERVAL_MS = 15 * 60 * 1000;
const PROBE_TIMEOUT_MS = 15 * 1000;
/** Metering bucket for the recovery probe's (tiny) spend, so it reconciles. */
export const HEALTHCHECK_USER_ID = 'healthcheck';

const OPENAI_BASE = 'https://api.openai.com/v1';

export type KeyName = 'main' | 'demo';
export type KeyProblem = 'key_rejected' | 'quota_exhausted' | 'forbidden';

interface KeyState {
	problem: { kind: KeyProblem; since: number } | null;
	failures: number[]; // timestamps of transient failures
	successes: number[];
}

const newKeyState = (): KeyState => ({ problem: null, failures: [], successes: [] });
let keys: Record<KeyName, KeyState> = { main: newKeyState(), demo: newKeyState() };
let serverErrors: number[] = [];
let serverRequests: number[] = [];

/** Tests only. */
export function resetHealthState(): void {
	keys = { main: newKeyState(), demo: newKeyState() };
	serverErrors = [];
	serverRequests = [];
}

/** Drop timestamps older than the window, and cap memory under heavy traffic. */
function push(list: number[], now: number): void {
	list.push(now);
	prune(list, now);
	if (list.length > 10_000) list.splice(0, list.length - 10_000);
}
function prune(list: number[], now: number): void {
	let stale = 0;
	while (stale < list.length && (list[stale] as number) < now - WINDOW_MS) stale++;
	if (stale) list.splice(0, stale);
}

/** Which configured key an API key string is, or null (e.g. unset). */
export function keyNameFor(apiKey: string): KeyName | null {
	if (!apiKey) return null;
	if (apiKey === openaiApiKey()) return 'main';
	if (apiKey === openaiDemoApiKey()) return 'demo';
	return null;
}

/** OpenAI's error `code` (falling back to `type`) from an error body, or null. */
export function openaiErrorCode(body: string): string | null {
	try {
		const error = (JSON.parse(body) as { error?: { code?: unknown; type?: unknown } })
			?.error;
		const code = error?.code ?? error?.type;
		return typeof code === 'string' ? code : null;
	} catch {
		return null;
	}
}

/**
 * Record the outcome of a real request made with one of our keys. `status` 0
 * means the request never got a response (network error, timeout).
 *
 * Classification:
 *   2xx            → success; clears any persistent problem on this key
 *   401            → key_rejected (revoked, expired, or mistyped key)
 *   403            → forbidden (project/org/region refuses it)
 *   429 + insufficient_quota → quota_exhausted (billing, or a project budget cap)
 *   other 429, 5xx, 0 → transient
 *   other 4xx      → the request's own fault; says nothing about the key
 */
export function recordUpstream(
	key: KeyName | null,
	status: number,
	errorCode: string | null = null,
	now = Date.now(),
): void {
	if (!key) return;
	const state = keys[key];
	const setProblem = (kind: KeyProblem) => {
		if (state.problem?.kind !== kind) state.problem = { kind, since: now };
	};
	if (status >= 200 && status < 300) {
		state.problem = null;
		push(state.successes, now);
	} else if (status === 401) {
		setProblem('key_rejected');
	} else if (status === 403) {
		setProblem('forbidden');
	} else if (status === 429 && errorCode === 'insufficient_quota') {
		setProblem('quota_exhausted');
	} else if (status === 429 || status >= 500 || status === 0) {
		push(state.failures, now);
	}
}

/** Counts every non-health request and every 5xx we send, for the error rate. */
export const serverErrorMiddleware = createMiddleware(async (c, next) => {
	await next();
	if (c.req.path === HEALTH_PATH) return;
	const now = Date.now();
	push(serverRequests, now);
	if (c.res.status >= 500) push(serverErrors, now);
});

interface Check {
	ok: boolean;
	reason?: string;
	[detail: string]: unknown;
}

function keyCheck(name: KeyName, configured: boolean, now: number): Check {
	if (!configured) {
		// The main key is required. A missing demo key is a supported setup
		// (sessionless traffic is refused instead), so it's reported, not failed.
		return name === 'main'
			? { ok: false, reason: 'not_configured' }
			: { ok: true, configured: false };
	}
	const state = keys[name];
	if (state.problem) {
		return {
			ok: false,
			reason: state.problem.kind,
			since: new Date(state.problem.since).toISOString(),
		};
	}
	prune(state.failures, now);
	prune(state.successes, now);
	const failures = state.failures.length;
	const total = failures + state.successes.length;
	const ok = failures < MIN_FAILURES || failures / total < UPSTREAM_FAILURE_RATIO;
	return {
		ok,
		...(ok ? {} : { reason: 'sustained_errors' }),
		last10m: { failures, successes: state.successes.length },
	};
}

function storageCheck(): Check {
	const dirs = [...new Set([dataDir(), logDir()])];
	let minFree = Number.POSITIVE_INFINITY;
	for (const dir of dirs) {
		try {
			accessSync(dir, constants.W_OK);
			const stats = statfsSync(dir);
			minFree = Math.min(minFree, stats.bavail * stats.bsize);
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			// A logs dir that doesn't exist yet is created on first write.
			if (code === 'ENOENT' && dir !== dataDir()) continue;
			return { ok: false, reason: 'not_writable', error: code ?? 'unknown' };
		}
	}
	const freeMb = Math.floor(minFree / 1024 ** 2);
	return minFree < MIN_FREE_BYTES
		? { ok: false, reason: 'low_disk', freeMb }
		: { ok: true, freeMb };
}

/** Mirrors logging.ts's logDir (not exported there, and only the path is needed). */
function logDir(): string {
	const explicit = (process.env.LOG_DIR ?? '').trim();
	return explicit || path.join(dataDir(), 'logs');
}

function databaseCheck(): Check {
	try {
		db().prepare('SELECT 1').get();
		return { ok: true };
	} catch (e) {
		return { ok: false, reason: 'unavailable', error: (e as { code?: string }).code ?? 'unknown' };
	}
}

function serverErrorsCheck(now: number): Check {
	prune(serverErrors, now);
	prune(serverRequests, now);
	const errors = serverErrors.length;
	const requests = serverRequests.length;
	const ok = errors < MIN_FAILURES || errors / requests < SERVER_ERROR_RATIO;
	return {
		ok,
		...(ok ? {} : { reason: 'sustained_errors' }),
		last10m: { errors, requests },
	};
}

export function healthReport(now = Date.now()) {
	const checks: Record<string, Check> = {
		openai_main: keyCheck('main', !!openaiApiKey(), now),
		openai_demo: keyCheck('demo', !!openaiDemoApiKey(), now),
		storage: storageCheck(),
		database: databaseCheck(),
		server_errors: serverErrorsCheck(now),
	};
	const failing = Object.keys(checks).filter((name) => !checks[name]?.ok);
	return {
		status: failing.length ? ('fail' as const) : ('ok' as const),
		failing,
		checks,
		gitCommit: gitCommit(),
	};
}

export function healthHandler(c: Context): Response {
	const report = healthReport();
	c.header('Cache-Control', 'no-store');
	return c.json(report, report.status === 'ok' ? 200 : 503);
}

// --- Background probe --------------------------------------------------------

async function probeKey(name: KeyName, apiKey: string): Promise<void> {
	const headers = { Authorization: `Bearer ${apiKey}` };
	// Free: lists models. Only an explicit invalid_api_key is trusted here: a
	// restricted key without the models-read permission also gets a 401 from this
	// endpoint while working fine for generation.
	try {
		const res = await fetch(`${OPENAI_BASE}/models`, {
			headers,
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		const code = res.ok ? null : openaiErrorCode(await res.text());
		if (res.status === 401 && code === 'invalid_api_key') {
			recordUpstream(name, 401, code);
		} else if (res.ok && keys[name].problem?.kind === 'key_rejected') {
			keys[name].problem = null; // the key works again
		} else if (!res.ok) {
			console.warn(`[health] ${name} key probe: ${res.status} ${code ?? ''}`);
		}
	} catch (e) {
		console.warn(`[health] ${name} key probe failed:`, (e as Error).message);
	}

	// Paid, so only while out of quota: one tiny request to see whether billing
	// has been fixed. While quota is exhausted it's refused, which costs nothing.
	if (keys[name].problem?.kind !== 'quota_exhausted') return;
	const startedAt = Date.now();
	try {
		const res = await fetch(`${OPENAI_BASE}/responses`, {
			method: 'POST',
			headers: { ...headers, 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: FALLBACK_MODEL, input: 'ok', max_output_tokens: 16 }),
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		const text = await res.text();
		recordUpstream(name, res.status, res.ok ? null : openaiErrorCode(text));
		if (res.ok) meterProbe(text, res.status, Date.now() - startedAt);
	} catch (e) {
		console.warn(`[health] ${name} quota probe failed:`, (e as Error).message);
	}
}

function meterProbe(text: string, status: number, durationMs: number): void {
	try {
		const body = JSON.parse(text) as {
			model?: string;
			usage?: { input_tokens?: number; output_tokens?: number };
		};
		recordUsage({
			userId: HEALTHCHECK_USER_ID,
			clientId: null,
			provider: 'openai',
			endpoint: 'responses',
			model: body.model ?? FALLBACK_MODEL,
			inputTokens: body.usage?.input_tokens ?? 0,
			cachedInputTokens: 0,
			outputTokens: body.usage?.output_tokens ?? 0,
			reasoningTokens: 0,
			status,
			streamed: false,
			durationMs,
			ttftMs: null,
		});
	} catch (e) {
		console.warn('[health] could not meter the quota probe:', (e as Error).message);
	}
}

export async function runHealthProbes(): Promise<void> {
	const main = openaiApiKey();
	const demo = openaiDemoApiKey();
	await Promise.all([
		main ? probeKey('main', main) : undefined,
		demo && demo !== main ? probeKey('demo', demo) : undefined,
	]);
}

/** Probe now and then on an interval. Called from index.ts only (never in tests). */
export function startHealthProbes(): void {
	void runHealthProbes();
	setInterval(() => void runHealthProbes(), PROBE_INTERVAL_MS).unref();
}
