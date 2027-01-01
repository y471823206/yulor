import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readSessionCookies } from '../lmc/sessionCookies';

export interface StarhubPortalAccount {
    id: string;
    role: string;
    enabled: boolean;
}

export interface StarhubPortalRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind?: string } | null>;
    loadAccount: (userId: string) => Promise<StarhubPortalAccount | null>;
    siteDir?: string;
    siteUrl?: () => string;
    siteLabel?: () => string;
    workbenchUpstream?: () => string;
    fetchImpl?: typeof fetch;
}

const MIME_BY_EXT: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
};

const HOP_BY_HOP_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'host',
    'content-length',
]);

function extractBearerToken(req: FastifyRequest): string | null {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string') return null;
    const match = auth.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

function isSameOriginHeader(req: FastifyRequest, expectedOrigin: string): boolean {
    const normalizedExpected = expectedOrigin.replace(/\/+$/, '');
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
    if (reqOrigin) return reqOrigin === normalizedExpected;
    const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
    if (referer) {
        try {
            return new URL(referer).origin === normalizedExpected;
        } catch {
            return false;
        }
    }
    return false;
}

function resolveDefaultSiteDir(): string {
    const explicit = process.env.STARHUB_SITE_DIR?.trim();
    if (explicit) return explicit;
    const dataDir = process.env.DATA_DIR?.trim() || '/srv/data';
    return path.join(dataDir, 'starhub-site');
}

function resolveDefaultSiteUrl(): string {
    return process.env.STARHUB_SITE_URL?.trim() || '';
}

function resolveDefaultSiteLabel(): string {
    return process.env.STARHUB_SITE_LABEL?.trim() || '久承星官网';
}

function resolveDefaultWorkbenchUpstream(): string {
    return (process.env.STARHUB_WORKBENCH_UPSTREAM?.trim() || '').replace(/\/+$/, '');
}

function allowSameOriginFrame(reply: FastifyReply): void {
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header(
        'Content-Security-Policy',
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http: ws: wss:; frame-ancestors 'self'",
    );
}

function renderStatusHtml(title: string, description: string, showRetry = false): string {
    const retryBtn = showRetry
        ? '<button onclick="location.reload()" style="margin-top:18px;padding:9px 20px;border-radius:10px;border:1px solid rgba(148,163,184,.35);background:#0f172a;color:#f8fafc;cursor:pointer;font-size:14px;">重新连接</button>'
        : '';
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;">
  <div style="max-width:460px;padding:32px 28px;border-radius:16px;background:#fff;border:1px solid #e2e8f0;box-shadow:0 8px 30px rgba(15,23,42,.06);text-align:center;">
    <h2 style="margin:0 0 10px;font-size:18px;font-weight:600;">${title}</h2>
    <p style="margin:0;font-size:14px;line-height:1.65;color:#475569;">${description}</p>
    ${retryBtn}
  </div>
</body>
</html>`;
}

export function registerStarhubPortalRoutes(
    app: FastifyInstance<any, any, any, any>,
    deps: StarhubPortalRouteDeps,
): void {
    const siteDir = path.resolve(deps.siteDir ?? resolveDefaultSiteDir());
    const getSiteUrl = deps.siteUrl ?? resolveDefaultSiteUrl;
    const getSiteLabel = deps.siteLabel ?? resolveDefaultSiteLabel;
    const getWorkbenchUpstream = deps.workbenchUpstream ?? resolveDefaultWorkbenchUpstream;
    const fetchImpl = deps.fetchImpl ?? fetch;

    async function authenticateRequest(req: FastifyRequest): Promise<{
        account: StarhubPortalAccount;
        authViaCookie: boolean;
    } | null> {
        const bearer = extractBearerToken(req);
        if (bearer) {
            const verified = await deps.verifyToken(bearer);
            if (!verified) return null;
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) return null;
            return { account, authViaCookie: false };
        }

        const cookies = readSessionCookies(req.headers.cookie);
        for (let i = cookies.length - 1; i >= 0; i -= 1) {
            const verified = await deps.verifyToken(cookies[i]);
            if (!verified) continue;
            if (verified.kind && verified.kind !== 'web') continue;
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) continue;
            return { account, authViaCookie: true };
        }
        return null;
    }

    async function requireAdmin(
        req: FastifyRequest,
        reply: FastifyReply,
        opts: { htmlResponse: boolean; requireSameOriginOnMutate?: boolean },
    ): Promise<StarhubPortalAccount | null> {
        const auth = await authenticateRequest(req);
        if (!auth) {
            if (opts.htmlResponse) {
                reply.code(401).type('text/html; charset=utf-8').send(
                    renderStatusHtml('请先登录 Yulor', '星枢工作台需要已登录的管理员账号才能访问。'),
                );
            } else {
                reply.code(401).send({ error: '请先登录 Yulor 管理员账号', code: 'unauthorized' });
            }
            return null;
        }
        if (auth.account.role !== 'admin') {
            if (opts.htmlResponse) {
                reply.code(403).type('text/html; charset=utf-8').send(
                    renderStatusHtml('无权访问星枢工作台', '星枢工作台仅限管理员权限查看与操作。'),
                );
            } else {
                reply.code(403).send({ error: '星枢工作台仅限管理员权限访问', code: 'admin_required' });
            }
            return null;
        }
        const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
        if (opts.requireSameOriginOnMutate && auth.authViaCookie && isMutating) {
            if (!isSameOriginHeader(req, deps.origin)) {
                reply.code(403).send({ error: '跨源写操作被拒绝', code: 'csrf_origin_required' });
                return null;
            }
        }
        return auth.account;
    }

    // 1. Portal configuration for frontend (site URL + admin-gated workbench flag)
    app.get('/v1/starhub/portal-config', async (req, reply) => {
        const auth = await authenticateRequest(req);
        if (!auth) {
            return reply.code(401).send({ error: 'unauthorized' });
        }
        const externalSiteUrl = getSiteUrl();
        const isAdmin = auth.account.role === 'admin';
        reply.header('Cache-Control', 'no-store');
        return reply.send({
            siteUrl: externalSiteUrl || '/starhub-site/',
            siteExternal: Boolean(externalSiteUrl),
            siteLabel: getSiteLabel(),
            workbenchEnabled: isAdmin,
            workbenchUrl: isAdmin ? '/starhub-workbench/' : null,
            workbenchLabel: '星枢工作台',
            workbenchUpstreamConfigured: isAdmin ? Boolean(getWorkbenchUpstream()) : false,
        });
    });

    // 2. Personal Website static hosting (/starhub-site/ -> /srv/data/starhub-site/)
    async function servePersonalSite(req: FastifyRequest, reply: FastifyReply, rawSubPath: string) {
        let decoded = rawSubPath;
        try {
            decoded = decodeURIComponent(rawSubPath);
        } catch {
            return reply.code(400).send({ error: 'Invalid path encoding' });
        }
        const normalizedRel = decoded.replace(/^\/+/, '') || 'index.html';
        const resolved = path.resolve(siteDir, normalizedRel);
        if (resolved !== siteDir && !resolved.startsWith(siteDir + path.sep)) {
            return reply.code(403).send({ error: 'Forbidden path' });
        }

        let targetFile = resolved;
        try {
            const stat = await fs.stat(targetFile);
            if (stat.isDirectory()) {
                targetFile = path.join(targetFile, 'index.html');
            }
            const content = await fs.readFile(targetFile);
            const ext = path.extname(targetFile).toLowerCase();
            reply.header('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=3600');
            return reply.type(MIME_BY_EXT[ext] || 'application/octet-stream').send(content);
        } catch {
            if (normalizedRel === 'index.html') {
                return reply.code(200).type('text/html; charset=utf-8').send(
                    renderStatusHtml(
                        '个人网站尚未上传',
                        '请将个人网站静态文件放到 /srv/data/starhub-site/index.html，或在 .env 中配置 STARHUB_SITE_URL 指向已部署的官网地址。',
                        true,
                    ),
                );
            }
            return reply.code(404).send({ error: 'Not found' });
        }
    }

    app.get('/starhub-site', async (_req, reply) => {
        return reply.redirect('/starhub-site/');
    });

    app.get('/starhub-site/*', async (req, reply) => {
        allowSameOriginFrame(reply);
        const wildcard = ((req.params as Record<string, string>)['*'] ?? '').trim();
        return servePersonalSite(req, reply, wildcard);
    });

    // 3. Strict Admin-Only Reverse Proxy for StarHub Workbench (/starhub-workbench/* & /api/*)
    async function proxyToStarhubWorkbench(
        req: FastifyRequest,
        reply: FastifyReply,
        upstreamPath: string,
        htmlResponse: boolean,
    ) {
        if (htmlResponse) {
            allowSameOriginFrame(reply);
        }
        const admin = await requireAdmin(req, reply, {
            htmlResponse,
            requireSameOriginOnMutate: true,
        });
        if (!admin) return;

        const upstreamBase = getWorkbenchUpstream();
        if (!upstreamBase) {
            if (htmlResponse) {
                return reply.code(503).type('text/html; charset=utf-8').send(
                    renderStatusHtml(
                        '星枢工作台尚未配置远端地址',
                        '请在 /opt/yulor-center/.env 中配置 STARHUB_WORKBENCH_UPSTREAM（例如指向本机 StarHub 的隧道地址），重启后即可查看与控制。',
                        true,
                    ),
                );
            }
            return reply.code(503).send({ error: 'STARHUB_WORKBENCH_UPSTREAM not configured' });
        }

        const rawUrl = req.raw.url || '/';
        const queryIdx = rawUrl.indexOf('?');
        const queryString = queryIdx >= 0 ? rawUrl.slice(queryIdx) : '';
        const targetUrl = `${upstreamBase}${upstreamPath}${queryString}`;

        const forwardHeaders: Record<string, string> = {};
        for (const [key, val] of Object.entries(req.headers)) {
            const lower = key.toLowerCase();
            if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'cookie' || lower === 'authorization') {
                continue;
            }
            if (typeof val === 'string') {
                forwardHeaders[key] = val;
            } else if (Array.isArray(val) && val.length > 0) {
                forwardHeaders[key] = val.join(', ');
            }
        }

        const method = req.method.toUpperCase();
        let body: string | Uint8Array | undefined;
        if (!['GET', 'HEAD'].includes(method) && req.body !== undefined && req.body !== null) {
            if (Buffer.isBuffer(req.body)) {
                body = new Uint8Array(req.body);
            } else if (typeof req.body === 'string') {
                body = req.body;
            } else {
                body = JSON.stringify(req.body);
                if (!forwardHeaders['content-type']) {
                    forwardHeaders['content-type'] = 'application/json; charset=utf-8';
                }
            }
        }

        try {
            const upstreamRes = await fetchImpl(targetUrl, {
                method,
                headers: forwardHeaders,
                body: body as any,
                redirect: 'manual',
            });

            reply.code(upstreamRes.status);
            const upstreamContentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
            const isUpstreamHtml = htmlResponse || upstreamContentType.includes('text/html');
            upstreamRes.headers.forEach((value, key) => {
                const lower = key.toLowerCase();
                if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-encoding' || lower === 'x-frame-options' || lower === 'content-security-policy') return;
                reply.header(key, value);
            });
            if (isUpstreamHtml) {
                allowSameOriginFrame(reply);
            }
            reply.header('Cache-Control', 'no-store');

            const arrayBuf = await upstreamRes.arrayBuffer();
            return reply.send(Buffer.from(arrayBuf));
        } catch {
            if (htmlResponse) {
                return reply.code(502).type('text/html; charset=utf-8').send(
                    renderStatusHtml(
                        '星枢工作台当前离线',
                        '无法连接到本机 StarHub 服务。请确认 Windows 电脑已开机且 StarHub 服务与隧道正常运行，然后点击下方重试。',
                        true,
                    ),
                );
            }
            return reply.code(502).send({ error: 'StarHub workbench upstream unreachable' });
        }
    }

    app.get('/starhub-workbench', async (_req, reply) => {
        return reply.redirect('/starhub-workbench/');
    });

    app.all('/starhub-workbench/*', async (req, reply) => {
        const wildcard = ((req.params as Record<string, string>)['*'] ?? '').trim();
        const upstreamPath = wildcard ? `/${wildcard}` : '/';
        const isHtml = req.method.toUpperCase() === 'GET' && (!wildcard || wildcard.endsWith('.html'));
        return proxyToStarhubWorkbench(req, reply, upstreamPath, isHtml);
    });

    app.all('/api/*', async (req, reply) => {
        const wildcard = ((req.params as Record<string, string>)['*'] ?? '').trim();
        return proxyToStarhubWorkbench(req, reply, `/api/${wildcard}`, false);
    });

    // Proxy StarHub Workbench brand & AI Partner avatar assets without colliding with Yulor Expo /assets/*
    app.get('/assets/avatars/*', async (req, reply) => {
        const wildcard = ((req.params as Record<string, string>)['*'] ?? '').trim();
        return proxyToStarhubWorkbench(req, reply, `/assets/avatars/${wildcard}`, false);
    });
    app.get('/assets/brand/*', async (req, reply) => {
        const wildcard = ((req.params as Record<string, string>)['*'] ?? '').trim();
        return proxyToStarhubWorkbench(req, reply, `/assets/brand/${wildcard}`, false);
    });

    // Serve hosted StarHub AI Partner onboarding/exam report HTMLs & assets (/demo/partners/*)
    const partnerReportsDir = path.resolve(
        process.env.STARHUB_PARTNER_REPORTS_DIR?.trim()
        || path.join(process.env.DATA_DIR?.trim() || '/srv/data', 'starhub-partner-reports'),
    );
    app.get('/demo/partners/*', async (req, reply) => {
        const rawRel = ((req.params as Record<string, string>)['*'] ?? '').trim().replace(/^\/+/, '');
        if (!rawRel || rawRel.includes('..') || rawRel.includes('\\') || !/^[a-z0-9._/-]{1,180}$/i.test(rawRel)) {
            return reply.code(400).type('text/plain; charset=utf-8').send('Invalid report path');
        }
        const target = path.resolve(partnerReportsDir, rawRel);
        if (!target.startsWith(partnerReportsDir + path.sep)) {
            return reply.code(400).type('text/plain; charset=utf-8').send('Invalid report path');
        }
        const ext = path.extname(target).toLowerCase();
        const mime = MIME_BY_EXT[ext];
        if (!mime) {
            return reply.code(404).type('text/plain; charset=utf-8').send('Unsupported asset type');
        }
        try {
            const bytes = await fs.readFile(target);
            reply.header('Cache-Control', 'private, max-age=300');
            return reply.type(mime).send(bytes);
        } catch {
            if (ext === '.html' || ext === '.htm') {
                return reply.code(404).type('text/html; charset=utf-8').send(
                    renderStatusHtml(
                        '未找到考核报告',
                        `未能找到对应的 AI Partner 考核报告文件（${rawRel}）。请确认报告已同步至服务端。`,
                        false,
                    ),
                );
            }
            return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
        }
    });
}
