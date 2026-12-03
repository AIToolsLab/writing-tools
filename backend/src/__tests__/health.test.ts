import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { closeDb } from '../db.js';
import {
	healthReport,
	recordUpstream,
	resetHealthState,
	runHealthProbes,
} from '../health.js';
import { summarizeUsage } from '../usage.js';

const json = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
const quotaError = () =>
	json({ error: { type: 'insufficient_quota', code: 'insufficient_quota' } }, 429);
const rateLimit = () =>
	json({ error: { type: 'requests', code: 'rate_limit_exceeded' } }, 429);

beforeEach(async () => {
	vi.stubEnv('DATA_DIR', await mkdtemp(path.join(tmpdir(), 'wt-health-')));
	vi.stubEnv('OPENAI_API_KEY', 'main-key');
	vi.stubEnv('OPENAI_DEMO_API_KEY', 'demo-key');
	resetHealthState();
});

afterEach(() => {
	closeDb();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('key classification', () => {
	it('flags quota exhaustion on one occurrence and holds it until a success', () => {
		recordUpstream('main', 429, 'insufficient_quota');
		expect(healthReport().checks.openai_main).toMatchObject({
			ok: false,
			reason: 'quota_exhausted',
		});
		// Other failures don't clear it…
		recordUpstream('main', 500);
		expect(healthReport().checks.openai_main?.ok).toBe(false);
		// …a success does.
		recordUpstream('main', 200);
		expect(healthReport().checks.openai_main?.ok).toBe(true);
	});

	it('flags a rejected key', () => {
		recordUpstream('demo', 401, 'invalid_api_key');
		const report = healthReport();
		expect(report.status).toBe('fail');
		expect(report.failing).toEqual(['openai_demo']);
		expect(report.checks.openai_demo?.reason).toBe('key_rejected');
	});

	it('tolerates occasional rate limits and 5xx', () => {
		for (let i = 0; i < 4; i++) recordUpstream('main', 429, 'rate_limit_exceeded');
		expect(healthReport().checks.openai_main?.ok).toBe(true);
	});

	it('fails on sustained transient errors, but not when most calls succeed', () => {
		for (let i = 0; i < 5; i++) recordUpstream('main', 503);
		expect(healthReport().checks.openai_main).toMatchObject({
			ok: false,
			reason: 'sustained_errors',
		});
		for (let i = 0; i < 10; i++) recordUpstream('main', 200);
		expect(healthReport().checks.openai_main?.ok).toBe(true);
	});

	it('forgets transient errors after the window', () => {
		const old = Date.now() - 11 * 60 * 1000;
		for (let i = 0; i < 10; i++) recordUpstream('main', 503, null, old);
		expect(healthReport().checks.openai_main?.ok).toBe(true);
	});

	it('ignores request-shaped 4xx', () => {
		for (let i = 0; i < 10; i++) recordUpstream('main', 400);
		expect(healthReport().checks.openai_main?.ok).toBe(true);
	});

	it('requires the main key but not the demo key', () => {
		vi.stubEnv('OPENAI_DEMO_API_KEY', '');
		expect(healthReport().checks.openai_demo).toEqual({ ok: true, configured: false });
		vi.stubEnv('OPENAI_API_KEY', '');
		expect(healthReport().checks.openai_main).toEqual({
			ok: false,
			reason: 'not_configured',
		});
	});
});

describe('GET /api/health', () => {
	it('answers 200 when healthy and 503 with reasons when not', async () => {
		const app = createApp();
		const ok = await app.request('/api/health');
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ status: 'ok', failing: [] });

		recordUpstream('main', 429, 'insufficient_quota');
		const bad = await app.request('/api/health');
		expect(bad.status).toBe(503);
		expect(await bad.json()).toMatchObject({
			status: 'fail',
			failing: ['openai_main'],
		});
	});

	it('fails the storage check on an unwritable data dir', async () => {
		// Beneath a regular file, so it can't exist (even as root, where W_OK
		// passes on any existing directory).
		const file = path.join(await mkdtemp(path.join(tmpdir(), 'wt-health-')), 'f');
		await writeFile(file, '');
		vi.stubEnv('DATA_DIR', path.join(file, 'data'));
		const report = healthReport();
		expect(report.checks.storage).toMatchObject({ ok: false, reason: 'not_writable' });
	});

	it('counts sustained 5xx responses from any route', async () => {
		const app = createApp();
		app.get('/api/boom', () => {
			throw new Error('boom');
		});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		for (let i = 0; i < 5; i++) await app.request('/api/boom');
		const report = healthReport();
		expect(report.checks.server_errors).toMatchObject({
			ok: false,
			last10m: { errors: 5, requests: 5 },
		});
	});
});

describe('the proxy feeds health', () => {
	const ask = (app: ReturnType<typeof createApp>, stream: boolean) =>
		app.request('/api/openai/chat/completions', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'gpt-4o', messages: [], stream }),
		});

	it('reads the quota code from a streaming request’s error response', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => quotaError()));
		const app = createApp(); // auth off: sessionless traffic uses the demo key
		const res = await ask(app, true);
		expect(res.status).toBe(429);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('insufficient_quota');
		expect(healthReport().checks.openai_demo?.reason).toBe('quota_exhausted');
	});

	it('does not flag an ordinary rate limit', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => rateLimit()));
		await ask(createApp(), false);
		expect(healthReport().status).toBe('ok');
	});

	it('counts a network failure as transient', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			}),
		);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const app = createApp();
		for (let i = 0; i < 5; i++) await ask(app, false);
		expect(healthReport().checks.openai_demo?.reason).toBe('sustained_errors');
	});
});

describe('runHealthProbes', () => {
	it('flags a key the models endpoint calls invalid', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: RequestInit) =>
				(init.headers as Record<string, string>).Authorization === 'Bearer demo-key'
					? json({ error: { code: 'invalid_api_key' } }, 401)
					: json({ data: [] }, 200),
			),
		);
		await runHealthProbes();
		expect(healthReport().failing).toEqual(['openai_demo']);
	});

	it('does not trust a 401 without invalid_api_key (restricted keys)', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => json({ error: { code: null, message: 'Missing scopes' } }, 401)),
		);
		await runHealthProbes();
		expect(healthReport().status).toBe('ok');
	});

	it('makes a paid call only while out of quota, and clears + meters it on success', async () => {
		const fetchMock = vi.fn(async (url: string) =>
			url.endsWith('/models')
				? json({ data: [] }, 200)
				: json({ model: 'gpt-6-luna', usage: { input_tokens: 8, output_tokens: 2 } }, 200),
		);
		vi.stubGlobal('fetch', fetchMock);

		await runHealthProbes();
		expect(fetchMock.mock.calls.every(([url]) => url.endsWith('/models'))).toBe(true);

		recordUpstream('main', 429, 'insufficient_quota');
		await runHealthProbes();
		expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/responses'))).toHaveLength(1);
		expect(healthReport().status).toBe('ok');
		expect(summarizeUsage(0, Date.now() + 1).map((r) => r.userId)).toEqual(['healthcheck']);
	});
});
