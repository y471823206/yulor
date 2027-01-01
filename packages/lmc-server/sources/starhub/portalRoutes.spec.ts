import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerStarhubPortalRoutes } from './portalRoutes';

const ADMIN_COOKIE = 'a'.repeat(43);
const MEMBER_COOKIE = 'b'.repeat(43);
const EXEC_COOKIE = 'c'.repeat(43);

async function createTestServer(opts?: {
    siteUrl?: string;
    upstream?: string;
    fetchImpl?: typeof fetch;
}) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'starhub-portal-test-'));
    await fs.writeFile(path.join(tmpDir, 'index.html'), '<h1>久承星个人网站 V5</h1>', 'utf8');

    const app = Fastify();
    registerStarhubPortalRoutes(app, {
        origin: 'https://ai.99starhub.com',
        siteDir: tmpDir,
        siteUrl: () => opts?.siteUrl ?? '',
        workbenchUpstream: () => opts?.upstream ?? 'http://127.0.0.1:4173',
        fetchImpl: opts?.fetchImpl ?? (vi.fn(async (input: any) => {
            const url = String(input);
            if (url.includes('/api/teammates')) {
                return new Response(JSON.stringify({ ok: true, teammates: ['xingling'] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response('<html><body>StarHub V6 Workbench</body></html>', {
                status: 200,
                headers: { 'content-type': 'text/html; charset=utf-8' },
            });
        }) as unknown as typeof fetch),
        verifyToken: async (token) => {
            if (token === ADMIN_COOKIE || token === 'admin-bearer') return { userId: 'u_admin', kind: 'web' };
            if (token === MEMBER_COOKIE || token === 'member-bearer') return { userId: 'u_member', kind: 'web' };
            if (token === EXEC_COOKIE || token === 'exec-bearer') return { userId: 'u_exec', kind: 'web' };
            return null;
        },
        loadAccount: async (userId) => {
            if (userId === 'u_admin') return { id: 'u_admin', role: 'admin', enabled: true };
            if (userId === 'u_member') return { id: 'u_member', role: 'member', enabled: true };
            if (userId === 'u_exec') return { id: 'u_exec', role: 'executive', enabled: true };
            return null;
        },
    });
    await app.ready();
    return { app, tmpDir };
}

describe('starhub portalRoutes', () => {
    const cleanups: Array<() => Promise<void>> = [];

    afterEach(async () => {
        while (cleanups.length) {
            const fn = cleanups.pop()!;
            await fn();
        }
    });

    it('serves hosted personal website and blocks path traversal', async () => {
        const { app, tmpDir } = await createTestServer();
        cleanups.push(async () => {
            await app.close();
            await fs.rm(tmpDir, { recursive: true, force: true });
        });

        const ok = await app.inject({ method: 'GET', url: '/starhub-site/' });
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toContain('久承星个人网站 V5');

        const traversal = await app.inject({ method: 'GET', url: '/starhub-site/a/%2e%2e/%2e%2e/secret.txt' });
        expect([400, 403, 404]).toContain(traversal.statusCode);
        expect(traversal.body).not.toContain('久承星个人网站');
    });

    it('returns workbenchEnabled=true ONLY for admin in portal-config', async () => {
        const { app, tmpDir } = await createTestServer({ siteUrl: 'https://99starhub.com' });
        cleanups.push(async () => {
            await app.close();
            await fs.rm(tmpDir, { recursive: true, force: true });
        });

        const adminRes = await app.inject({
            method: 'GET',
            url: '/v1/starhub/portal-config',
            headers: { authorization: 'Bearer admin-bearer' },
        });
        expect(adminRes.statusCode).toBe(200);
        expect(adminRes.json()).toMatchObject({
            siteUrl: 'https://99starhub.com',
            siteExternal: true,
            workbenchEnabled: true,
            workbenchUrl: '/starhub-workbench/',
        });

        const memberRes = await app.inject({
            method: 'GET',
            url: '/v1/starhub/portal-config',
            headers: { authorization: 'Bearer member-bearer' },
        });
        expect(memberRes.statusCode).toBe(200);
        expect(memberRes.json()).toMatchObject({
            siteUrl: 'https://99starhub.com',
            workbenchEnabled: false,
            workbenchUrl: null,
        });
    });

    it('enforces strict admin-only access on /starhub-workbench/* and /api/*', async () => {
        const { app, tmpDir } = await createTestServer();
        cleanups.push(async () => {
            await app.close();
            await fs.rm(tmpDir, { recursive: true, force: true });
        });

        // Unauthenticated -> 401
        expect((await app.inject({ method: 'GET', url: '/starhub-workbench/' })).statusCode).toBe(401);
        expect((await app.inject({ method: 'GET', url: '/api/teammates' })).statusCode).toBe(401);

        // Regular member -> 403
        expect((await app.inject({
            method: 'GET',
            url: '/starhub-workbench/',
            headers: { cookie: `lmc_session=${MEMBER_COOKIE}` },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'GET',
            url: '/api/teammates',
            headers: { cookie: `lmc_session=${MEMBER_COOKIE}` },
        })).statusCode).toBe(403);

        // Executive (non-admin) -> 403
        expect((await app.inject({
            method: 'GET',
            url: '/starhub-workbench/',
            headers: { cookie: `lmc_session=${EXEC_COOKIE}` },
        })).statusCode).toBe(403);

        // Admin -> 200 proxied
        const wb = await app.inject({
            method: 'GET',
            url: '/starhub-workbench/',
            headers: { cookie: `lmc_session=${ADMIN_COOKIE}` },
        });
        expect(wb.statusCode).toBe(200);
        expect(wb.body).toContain('StarHub V6 Workbench');

        const apiGet = await app.inject({
            method: 'GET',
            url: '/api/teammates',
            headers: { cookie: `lmc_session=${ADMIN_COOKIE}` },
        });
        expect(apiGet.statusCode).toBe(200);
        expect(apiGet.json()).toEqual({ ok: true, teammates: ['xingling'] });

        // Cookie-auth POST without same-origin -> 403 CSRF guard
        const badPost = await app.inject({
            method: 'POST',
            url: '/api/teammates',
            headers: { cookie: `lmc_session=${ADMIN_COOKIE}`, origin: 'https://evil.example' },
            payload: { a: 1 },
        });
        expect(badPost.statusCode).toBe(403);

        // Cookie-auth POST with same-origin -> 200
        const goodPost = await app.inject({
            method: 'POST',
            url: '/api/teammates',
            headers: { cookie: `lmc_session=${ADMIN_COOKIE}`, origin: 'https://ai.99starhub.com' },
            payload: { a: 1 },
        });
        expect(goodPost.statusCode).toBe(200);
    });
});
