import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { Auth } from '../auth.js';
import { closeDb, db } from '../db.js';

const app = createApp();

/**
 * Minimal Better Auth stub: getSession returns the given user (or null), and
 * updateUser/deleteUser record their calls. Cast to Auth — we only touch the
 * surface the app handlers use.
 */
function makeAuthApp(
	user: {
		id: string;
		loggingConsent?: string;
		isAnonymous?: boolean;
		email?: string;
	} | null,
) {
	const calls: { updateUser: unknown[]; deleteUser: unknown[] } = {
		updateUser: [],
		deleteUser: [],
	};
	const auth = {
		handler: async () => new Response(null),
		// The consent route writes through internalAdapter, not api.updateUser
		// (see app.ts for why: the public updateUser rejects input:false fields at
		// runtime). This mock therefore exposes internalAdapter.updateUser and
		// deliberately omits api.updateUser, matching what the live route can and
		// cannot call.
		$context: Promise.resolve({
			internalAdapter: {
				updateUser: async (userId: string, data: unknown) => {
					calls.updateUser.push({ userId, data });
					return {};
				},
			},
		}),
		api: {
			getSession: async () => (user ? { user } : null),
			deleteUser: async (args: unknown) => {
				calls.deleteUser.push(args);
				return { success: true, message: 'ok' };
			},
		},
	} as unknown as Auth;
	return { app: createApp({ auth }), calls };
}

beforeEach(async () => {
	vi.stubEnv("LOG_DIR", await mkdtemp(path.join(tmpdir(), 'wt-app-')));
	// Routes that read spend caps (realtime, /api/me/quota) open the app DB.
	vi.stubEnv('DATA_DIR', await mkdtemp(path.join(tmpdir(), 'wt-app-db-')));
});

afterEach(() => {
	// unstub mocks and env are set in vitest.config.ts.
	closeDb();
});

describe('GET /api/ping', () => {
	it('returns an ISO timestamp and the git commit', async () => {
		const res = await app.request('/api/ping');
		expect(res.status).toBe(200);
		const body = (await res.json()) as { timestamp: string; gitCommit: string };
		expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
		expect(body.gitCommit).toBe('unknown');
	});
});

async function readUserLog(userId: string) {
	const content = await readFile(
		path.join(process.env.LOG_DIR as string, `${userId}.jsonl`),
		'utf8',
	);
	return JSON.parse(content.trim());
}

describe('POST /api/log', () => {
	it('rejects unauthenticated requests with 401', async () => {
		const { app: authApp } = makeAuthApp(null);
		const res = await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ event: 'saved' }),
		});
		expect(res.status).toBe(401);
	});

	it('keys the log by the session user id and ignores any client username', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'user-123',
			loggingConsent: 'document',
		});
		const res = await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				username: 'spoofed',
				event: 'saved',
				timestamp: 123,
				usage: { detail: 'hello' },
			}),
		});
		expect(res.status).toBe(200);
		const entry = await readUserLog('user-123');
		expect(entry.username).toBe('user-123');
		expect(entry.event).toBe('saved');
		expect(entry.extra_data.client_timestamp).toBe(123);
		expect(entry.extra_data.usage).toEqual({ detail: 'hello' });
		expect(entry.extra_data.username).toBeUndefined();
	});

	it("strips content above the user's consent level ('usage')", async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-usage',
			loggingConsent: 'usage',
		});
		await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'suggestion_shown',
				usage: { generationType: 'example_sentences' },
				ai_output: { result: 'AI text' },
				document: { docContext: { beforeCursor: 'secret doc' } },
			}),
		});
		const entry = await readUserLog('usr-usage');
		expect(entry.extra_data.usage).toEqual({
			generationType: 'example_sentences',
		});
		expect(entry.extra_data).not.toHaveProperty('ai_output');
		expect(entry.extra_data).not.toHaveProperty('document');
		// Stripping by level is consent working, not a classification mistake.
		expect(entry.extra_data).not.toHaveProperty('unclassified_keys');
	});

	it('drops fields outside a bucket at every level, reporting only their names', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-unclassified',
			loggingConsent: 'document',
		});
		await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'brief_edited',
				// An old-style flat field nobody classified — the #615 failure.
				brief: 'my secret thesis',
				usage: { field: 'audience', excerpt: { text: 'nested text' } },
			}),
		});
		const entry = await readUserLog('usr-unclassified');
		expect(entry.extra_data.usage).toEqual({ field: 'audience' });
		expect(entry.extra_data).not.toHaveProperty('brief');
		expect(entry.extra_data.unclassified_keys).toEqual([
			'brief',
			'usage.excerpt',
		]);
		expect(JSON.stringify(entry)).not.toContain('secret thesis');
		expect(JSON.stringify(entry)).not.toContain('nested text');
	});

	it("logs nothing at level 'none' but still returns 200", async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-none',
			loggingConsent: 'none',
		});
		const res = await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ event: 'ShowSuggestion' }),
		});
		expect(res.status).toBe(200);
		await expect(readUserLog('usr-none')).rejects.toThrow(); // no file written
	});

	it('promotes schema_version and page to top-level columns', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-schema',
			loggingConsent: 'document',
		});
		const res = await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'suggestion_requested',
				schema_version: 1,
				page: 'draft',
				usage: { generationType: 'example_sentences' },
			}),
		});
		expect(res.status).toBe(200);

		const entry = await readUserLog('usr-schema');
		expect(entry.schema_version).toBe(1);
		expect(entry.page).toBe('draft');
		// Promoted columns must not linger in extra_data.
		expect(entry.extra_data).not.toHaveProperty('schema_version');
		expect(entry.extra_data).not.toHaveProperty('page');
		expect(entry.extra_data.usage.generationType).toBe('example_sentences');
	});

	it('stores doc_id, session_id and the applied consent level as columns', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-ids',
			loggingConsent: 'ai_output',
		});
		await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'suggestion_requested',
				doc_id: '0b6f3c1e-1d2a-4c8e-9a51-2f7d3b9e6c10',
				session_id: 'a1b2c3d4e5f6a7b8',
			}),
		});
		const entry = await readUserLog('usr-ids');
		expect(entry.doc_id).toBe('0b6f3c1e-1d2a-4c8e-9a51-2f7d3b9e6c10');
		expect(entry.session_id).toBe('a1b2c3d4e5f6a7b8');
		expect(entry.consent_level).toBe('ai_output');
		// Columns, not unclassified payload.
		expect(entry.extra_data).not.toHaveProperty('unclassified_keys');
	});

	it('nulls ids that do not look like ids', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-bad-ids',
			loggingConsent: 'document',
		});
		await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'e',
				doc_id: 'My Thesis Draft.docx',
				session_id: 42,
			}),
		});
		const entry = await readUserLog('usr-bad-ids');
		expect(entry.doc_id).toBeNull();
		expect(entry.session_id).toBeNull();
		expect(JSON.stringify(entry)).not.toContain('Thesis');
	});

	it('defaults schema_version to 0 and page to null for pre-schema clients', async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-legacy',
			loggingConsent: 'document',
		});
		const res = await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ event: 'legacy_event' }),
		});
		expect(res.status).toBe(200);

		const entry = await readUserLog('usr-legacy');
		expect(entry.schema_version).toBe(0);
		expect(entry.page).toBeNull();
	});
});

describe('POST /api/me/consent', () => {
	it('rejects an invalid level and accepts a valid one via updateUser', async () => {
		const { app: authApp, calls } = makeAuthApp({
			id: 'usr-1',
			loggingConsent: 'usage',
		});

		const bad = await authApp.request('/api/me/consent', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ level: 'everything' }),
		});
		expect(bad.status).toBe(400);

		const good = await authApp.request('/api/me/consent', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ level: 'ai_output' }),
		});
		expect(good.status).toBe(200);
		expect(calls.updateUser).toEqual([
			{
				userId: 'usr-1',
				data: expect.objectContaining({
					loggingConsent: 'ai_output',
					consentUpdatedAt: expect.any(Date),
				}),
			},
		]);
		// The reply carries the same moment that was written. JSON has no date
		// type, so the Date arrives as its ISO string.
		const written = (
			calls.updateUser[0] as { data: { consentUpdatedAt: Date } }
		).data.consentUpdatedAt;
		expect(await good.json()).toEqual({
			loggingConsent: 'ai_output',
			consentUpdatedAt: written.toISOString(),
		});
	});

	it('401s without a session', async () => {
		const { app: authApp } = makeAuthApp(null);
		const res = await authApp.request('/api/me/consent', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ level: 'usage' }),
		});
		expect(res.status).toBe(401);
	});
});

describe('DELETE /api/me/activity', () => {
	it("erases the authenticated user's logged activity", async () => {
		const { app: authApp } = makeAuthApp({
			id: 'usr-del',
			loggingConsent: 'document',
		});
		// Write a log entry, confirm it exists, then erase.
		await authApp.request('/api/log', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ event: 'saved' }),
		});
		await readUserLog('usr-del'); // throws if missing

		const res = await authApp.request('/api/me/activity', { method: 'DELETE' });
		expect(res.status).toBe(200);
		await expect(readUserLog('usr-del')).rejects.toThrow();
	});

	it('401s without a session', async () => {
		const { app: authApp } = makeAuthApp(null);
		const res = await authApp.request('/api/me/activity', { method: 'DELETE' });
		expect(res.status).toBe(401);
	});
});

describe('POST /api/openai/chat/completions', () => {
	it('injects the API key and forwards the body', async () => {
		vi.stubEnv("OPENAI_API_KEY", 'sk-test-123');
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response('data: ok\n\n', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		const res = await app.request('/api/openai/chat/completions', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
		});

		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toContain('api.openai.com');
		expect((init.headers as Record<string, string>).Authorization).toBe(
			'Bearer sk-test-123',
		);
		expect(init.body).toContain('gpt-4o');
	});
});

describe('POST /api/openai/realtime/session', () => {
	/** The mint call never reaches OpenAI when the route refuses first. */
	function stubUpstream() {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				new Response(JSON.stringify({ value: 'ek_test' }), { status: 200 }),
			);
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	}

	it('401s without a session when auth is on, without minting', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'sk-main');
		const fetchMock = stubUpstream();
		const { app: authApp } = makeAuthApp(null);

		const res = await authApp.request('/api/openai/realtime/session', {
			method: 'POST',
		});

		expect(res.status).toBe(401);
		// The point of the gate: no ephemeral credential was minted against our key.
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('refuses a signed-in user with a spend cap — voice is unmetered', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'sk-main');
		const fetchMock = stubUpstream();
		const { app: authApp } = makeAuthApp({
			id: 'user-1',
			email: 'writer@calvin.edu',
		});

		const res = await authApp.request('/api/openai/realtime/session', {
			method: 'POST',
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({
			error: { code: 'voice_unavailable' },
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('mints against the main key for a signed-in user exempt from caps', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'sk-main');
		const fetchMock = stubUpstream();
		db().prepare(`INSERT INTO user_quota (user_id, exempt) VALUES ('user-1', 1)`).run();
		// Allowlisted address — the route enforces the same beta gate as the proxy.
		const { app: authApp } = makeAuthApp({
			id: 'user-1',
			email: 'writer@calvin.edu',
		});

		const res = await authApp.request('/api/openai/realtime/session', {
			method: 'POST',
		});

		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toContain('realtime/client_secrets');
		expect((init.headers as Record<string, string>).Authorization).toBe(
			'Bearer sk-main',
		);
	});

	it('403s a signed-in user outside the beta allowlist', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'sk-main');
		const fetchMock = stubUpstream();
		const { app: authApp } = makeAuthApp({
			id: 'user-2',
			email: 'someone@example.com',
		});

		const res = await authApp.request('/api/openai/realtime/session', {
			method: 'POST',
		});

		expect(res.status).toBe(403);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('refuses demo users, anonymous or sessionless, even with a demo key', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'sk-main');
		vi.stubEnv('OPENAI_DEMO_API_KEY', 'sk-demo');
		const fetchMock = stubUpstream();

		const { app: anonApp } = makeAuthApp({ id: 'anon-1', isAnonymous: true });
		const anonRes = await anonApp.request('/api/openai/realtime/session', {
			method: 'POST',
		});
		expect(anonRes.status).toBe(403);

		const { app: sessionlessApp } = makeAuthApp(null);
		const sessionlessRes = await sessionlessApp.request(
			'/api/openai/realtime/session',
			{ method: 'POST' },
		);
		expect(sessionlessRes.status).toBe(403);

		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('log-viewer secret gate', () => {
	it('rejects logs_poll with a wrong secret and accepts the right one', async () => {
		vi.stubEnv("LOG_SECRET", 'super-secret');

		const bad = await app.request('/api/logs_poll', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ log_positions: {}, secret: 'nope' }),
		});
		expect(bad.status).toBe(403);

		const good = await app.request('/api/logs_poll', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ log_positions: {}, secret: 'super-secret' }),
		});
		expect(good.status).toBe(200);
		expect(await good.json()).toEqual([]);
	});

	it('returns 500 when LOG_SECRET is unset', async () => {
		vi.stubEnv("LOG_SECRET", undefined);
		const res = await app.request('/api/download_logs');
		expect(res.status).toBe(500);
	});
});
