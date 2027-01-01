#!/usr/bin/env node
/**
 * Ula / StarHub real headless browser + HTTP patrol probe.
 * Runs inside VM against local http://127.0.0.1:4193 and http://127.0.0.1:4173
 * (bypasses Cloudflare Access while exercising real DOM, JS console, HTTP routes,
 * iframe headers, AI Partner exam reports, and StarHub DevLine API).
 *
 * Exit code: 0 if all checks pass, 2 if any failure is detected.
 * Always prints a single compact JSON report to stdout.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const YULOR_BASE = (process.env.ULA_PATROL_YULOR_URL || 'http://127.0.0.1:4193').replace(/\/+$/, '');
const STARHUB_BASE = (process.env.ULA_PATROL_STARHUB_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const CHROME_BIN = process.env.ULA_PATROL_CHROME_BIN || '/usr/bin/google-chrome';

const PARTNER_REPORTS = [
    { slug: 'qiwu', name: '齐物' },
    { slug: 'zhishui', name: '止水' },
    { slug: 'youren', name: '游刃' },
    { slug: 'jiandu', name: '见独' },
    { slug: 'xinzhai', name: '心斋' },
    { slug: 'xubai', name: '虚白' },
];

async function fetchWithTimeout(url, opts = {}, timeoutMs = 10_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...opts, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function runHttpChecks() {
    const results = [];

    // 1. Yulor /health
    try {
        const res = await fetchWithTimeout(`${YULOR_BASE}/health`);
        const json = await res.json().catch(() => null);
        const ok = res.status === 200 && json?.status === 'ok';
        results.push({
            id: 'yulor-health',
            area: '中心服务',
            ok,
            severity: 'P0',
            title: 'Ula 中心服务健康检查异常',
            evidence: ok ? 'HTTP 200 status=ok' : `HTTP ${res.status} body=${JSON.stringify(json)}`,
        });
    } catch (err) {
        results.push({
            id: 'yulor-health',
            area: '中心服务',
            ok: false,
            severity: 'P0',
            title: 'Ula 中心服务无法连接',
            evidence: String(err?.message || err),
        });
    }

    // 2. /starhub-site/ (200 + SAMEORIGIN)
    try {
        const res = await fetchWithTimeout(`${YULOR_BASE}/starhub-site/`);
        const xfo = String(res.headers.get('x-frame-options') || '').toUpperCase();
        const csp = String(res.headers.get('content-security-policy') || '');
        const text = await res.text();
        const ok = res.status === 200 && xfo === 'SAMEORIGIN' && csp.includes("frame-ancestors 'self'") && text.length > 200;
        results.push({
            id: 'starhub-site',
            area: '个人官网',
            ok,
            severity: 'P1',
            title: '久承星官网页面或嵌入头异常',
            evidence: ok ? `HTTP 200, ${text.length} bytes, SAMEORIGIN` : `HTTP ${res.status}, XFO=${xfo}, bytes=${text.length}`,
        });
    } catch (err) {
        results.push({
            id: 'starhub-site',
            area: '个人官网',
            ok: false,
            severity: 'P1',
            title: '久承星官网页面请求失败',
            evidence: String(err?.message || err),
        });
    }

    // 3. /starhub-workbench/ iframe headers + upstream 4173 health
    try {
        const [proxyRes, upstreamRes] = await Promise.all([
            fetchWithTimeout(`${YULOR_BASE}/starhub-workbench/`),
            fetchWithTimeout(`${STARHUB_BASE}/`),
        ]);
        const xfo = String(proxyRes.headers.get('x-frame-options') || '').toUpperCase();
        const csp = String(proxyRes.headers.get('content-security-policy') || '');
        const upstreamHtml = await upstreamRes.text();
        const ok = (proxyRes.status === 200 || proxyRes.status === 401)
            && xfo === 'SAMEORIGIN'
            && csp.includes("frame-ancestors 'self'")
            && upstreamRes.status === 200
            && upstreamHtml.length > 10_000;
        results.push({
            id: 'starhub-workbench',
            area: '星枢工作台',
            ok,
            severity: 'P0',
            title: '星枢工作台白屏或上游连接断开',
            evidence: ok
                ? `proxy=${proxyRes.status} SAMEORIGIN, upstream=200 (${upstreamHtml.length} bytes)`
                : `proxy=${proxyRes.status} XFO=${xfo}, upstream=${upstreamRes.status} (${upstreamHtml.length} bytes)`,
        });
    } catch (err) {
        results.push({
            id: 'starhub-workbench',
            area: '星枢工作台',
            ok: false,
            severity: 'P0',
            title: '星枢工作台无法访问',
            evidence: String(err?.message || err),
        });
    }

    // 4. StarHub DevLine API
    try {
        const res = await fetchWithTimeout(`${STARHUB_BASE}/api/dev/items?projectId=99starhub`);
        const json = await res.json().catch(() => null);
        const ok = res.status === 200 && json?.ok === true && Array.isArray(json?.items);
        results.push({
            id: 'starhub-devline-api',
            area: '星枢产研线',
            ok,
            severity: 'P1',
            title: '星枢产研线工单接口异常',
            evidence: ok ? `HTTP 200, items=${json.items.length}` : `HTTP ${res.status} ok=${json?.ok}`,
        });
    } catch (err) {
        results.push({
            id: 'starhub-devline-api',
            area: '星枢产研线',
            ok: false,
            severity: 'P1',
            title: '星枢产研线工单接口无法连通',
            evidence: String(err?.message || err),
        });
    }

    // 5. All 6 AI Partner Exam Reports
    for (const p of PARTNER_REPORTS) {
        const path = `/demo/partners/${p.slug}-exam-report.html`;
        try {
            const res = await fetchWithTimeout(`${YULOR_BASE}${path}`);
            const html = await res.text();
            const hasTitle = /<title>[^<]+<\/title>/i.test(html);
            const isNotFound = html.includes('未找到考核报告') || html.includes('Something went wrong');
            const ok = res.status === 200 && html.length > 5000 && hasTitle && !isNotFound;
            results.push({
                id: `partner-report-${p.slug}`,
                area: 'AI Partner 上岗证',
                ok,
                severity: 'P1',
                title: `${p.name}的上岗证考核报告页面打不开或内容为空`,
                evidence: ok ? `HTTP 200, ${html.length} bytes` : `HTTP ${res.status}, bytes=${html.length}, path=${path}`,
            });
        } catch (err) {
            results.push({
                id: `partner-report-${p.slug}`,
                area: 'AI Partner 上岗证',
                ok: false,
                severity: 'P1',
                title: `${p.name}的上岗证考核报告请求失败`,
                evidence: String(err?.message || err),
            });
        }
    }

    return results;
}

async function runHeadlessBrowserSmoke() {
    if (!existsSync(CHROME_BIN)) {
        return [{
            id: 'headless-chrome-spa',
            area: '前端页面渲染',
            ok: false,
            severity: 'P1',
            title: '巡检浏览器未就绪',
            evidence: `Chrome binary not found at ${CHROME_BIN}`,
        }];
    }

    const userDataDir = mkdtempSync(join(tmpdir(), 'ula-patrol-chrome-'));
    const port = 19222 + Math.floor(Math.random() * 500);
    const chrome = spawn(CHROME_BIN, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
    ], { stdio: 'ignore' });

    const cleanup = () => {
        try { chrome.kill('SIGKILL'); } catch {}
        try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    };

    try {
        // Wait for DevTools HTTP endpoint
        let wsUrl = '';
        for (let i = 0; i < 30; i += 1) {
            try {
                const res = await fetchWithTimeout(`http://127.0.0.1:${port}/json/list`, {}, 1000);
                const targets = await res.json();
                const page = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null;
                if (page?.webSocketDebuggerUrl) {
                    wsUrl = page.webSocketDebuggerUrl;
                    break;
                }
            } catch {}
            await new Promise((r) => setTimeout(r, 250));
        }
        if (!wsUrl) {
            return [{
                id: 'headless-chrome-spa',
                area: '前端页面渲染',
                ok: false,
                severity: 'P1',
                title: '无头浏览器启动超时',
                evidence: `CDP endpoint on port ${port} did not become ready`,
            }];
        }

        const ws = new WebSocket(wsUrl);
        await new Promise((resolve, reject) => {
            ws.addEventListener('open', resolve, { once: true });
            ws.addEventListener('error', reject, { once: true });
        });

        let nextId = 1;
        const pending = new Map();
        const consoleErrors = [];
        const pageErrors = [];
        const failedRequests = [];

        ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id && pending.has(msg.id)) {
                const { resolve, reject } = pending.get(msg.id);
                pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result);
                return;
            }
            if (msg.method === 'Runtime.exceptionThrown') {
                const details = msg.params?.exceptionDetails;
                const text = details?.exception?.description || details?.text || 'Uncaught JS exception';
                pageErrors.push(String(text).slice(0, 300));
            } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
                const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
                if (text) consoleErrors.push(text.slice(0, 300));
            } else if (msg.method === 'Network.responseReceived') {
                const status = msg.params?.response?.status;
                const url = String(msg.params?.response?.url || '');
                if (typeof status === 'number' && status >= 500 && url.startsWith(YULOR_BASE)) {
                    failedRequests.push(`${status} ${url}`);
                }
            }
        });

        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = nextId++;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
        });

        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.enable');
        await send('Page.navigate', { url: `${YULOR_BASE}/` });
        await new Promise((r) => setTimeout(r, 4500));

        const evalRes = await send('Runtime.evaluate', {
            expression: `JSON.stringify({
                title: document.title,
                bodyLen: (document.body?.innerText || '').trim().length,
                hasCrash: (document.body?.innerText || '').includes('Something went wrong'),
                snippet: (document.body?.innerText || '').trim().slice(0, 200)
            })`,
            returnByValue: true,
        });
        const dom = JSON.parse(evalRes?.result?.value || '{}');
        const ok = !dom.hasCrash && dom.bodyLen > 10 && pageErrors.length === 0 && failedRequests.length === 0;
        const results = [{
            id: 'headless-chrome-spa',
            area: '前端页面渲染',
            ok,
            severity: 'P0',
            title: 'Ula 网页前端渲染白屏或出现 JS 崩溃',
            evidence: ok
                ? `title="${dom.title}", bodyLen=${dom.bodyLen}, pageErrors=0, http5xx=0`
                : `hasCrash=${dom.hasCrash}, bodyLen=${dom.bodyLen}, pageErrors=${JSON.stringify(pageErrors)}, consoleErrors=${JSON.stringify(consoleErrors.slice(0, 3))}, http5xx=${JSON.stringify(failedRequests)}`,
        }];

        // Deep click-through patrol inside StarHub Workbench (checks broken <img>, nested <iframe>, JS errors across nav views)
        const wbPageErrors = [];
        const wbFailedAssets = [];
        ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.method === 'Runtime.exceptionThrown') {
                const details = msg.params?.exceptionDetails;
                wbPageErrors.push(String(details?.exception?.description || details?.text || 'JS error').slice(0, 200));
            } else if (msg.method === 'Network.responseReceived') {
                const status = msg.params?.response?.status;
                const url = String(msg.params?.response?.url || '');
                if (typeof status === 'number' && status >= 400 && url.startsWith(STARHUB_BASE)) {
                    wbFailedAssets.push(`${status} ${url}`);
                }
            }
        });

        await send('Page.navigate', { url: `${STARHUB_BASE}/` });
        await new Promise((r) => setTimeout(r, 2500));

        const tabsToClick = ['内容产线', '搜推策略', '产品研发', 'AI Partner'];
        const brokenImages = [];
        const brokenIframes = [];

        for (const tabLabel of tabsToClick) {
            await send('Runtime.evaluate', {
                expression: `(() => {
                    const els = Array.from(document.querySelectorAll('a,button,[role="button"],li,div,span'));
                    const hit = els.find(el => el.children.length === 0 && (el.textContent || '').trim() === ${JSON.stringify(tabLabel)});
                    if (hit) hit.click();
                    return Boolean(hit);
                })()`,
                returnByValue: true,
            });
            await new Promise((r) => setTimeout(r, 1200));

            const auditRes = await send('Runtime.evaluate', {
                expression: `JSON.stringify({
                    brokenImgs: Array.from(document.querySelectorAll('img'))
                        .filter(img => {
                            const s = (img.getAttribute('src') || '').trim();
                            return s && img.offsetParent !== null && img.complete && img.naturalWidth === 0;
                        })
                        .map(img => img.getAttribute('src'))
                        .slice(0, 5),
                    iframeSrcs: Array.from(document.querySelectorAll('iframe'))
                        .map(f => f.getAttribute('src') || '')
                        .filter(Boolean)
                        .slice(0, 5)
                })`,
                returnByValue: true,
            });
            const audit = JSON.parse(auditRes?.result?.value || '{}');
            for (const src of (audit.brokenImgs || [])) {
                brokenImages.push(`${tabLabel}:${src}`);
            }
            for (const src of (audit.iframeSrcs || [])) {
                if (src.startsWith('/')) {
                    try {
                        const r = await fetchWithTimeout(`${STARHUB_BASE}${src}`);
                        const ct = String(r.headers.get('content-type') || '');
                        if (r.status !== 200 || !ct.includes('text/html')) {
                            brokenIframes.push(`${tabLabel}:${src} (HTTP ${r.status})`);
                        }
                    } catch (e) {
                        brokenIframes.push(`${tabLabel}:${src} (${e.message})`);
                    }
                }
            }
        }

        ws.close();
        const wbOk = wbPageErrors.length === 0 && wbFailedAssets.length === 0 && brokenImages.length === 0 && brokenIframes.length === 0;
        results.push({
            id: 'starhub-workbench-deep-click',
            area: '星枢工作台实测点击',
            ok: wbOk,
            severity: 'P1',
            title: '星枢工作台子页面存在破图、预览空白或报错',
            evidence: wbOk
                ? `clicked ${tabsToClick.join('/')}: 0 broken images, 0 broken iframes, 0 JS/HTTP errors`
                : `brokenImgs=${JSON.stringify(brokenImages)}, brokenIframes=${JSON.stringify(brokenIframes)}, httpErrors=${JSON.stringify(wbFailedAssets.slice(0, 5))}, jsErrors=${JSON.stringify(wbPageErrors.slice(0, 3))}`,
        });
        return results;
    } catch (err) {
        return [{
            id: 'headless-chrome-spa',
            area: '前端页面渲染',
            ok: false,
            severity: 'P1',
            title: '前端页面无头浏览器巡检执行异常',
            evidence: String(err?.message || err),
        }];
    } finally {
        cleanup();
    }
}

async function main() {
    const httpResults = await runHttpChecks();
    const browserResults = await runHeadlessBrowserSmoke();
    const checks = [...httpResults, ...browserResults];
    const failures = checks.filter((c) => !c.ok);
    const report = {
        ok: failures.length === 0,
        checkedAt: new Date().toISOString(),
        total: checks.length,
        passed: checks.length - failures.length,
        failed: failures.length,
        failures,
    };
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 2);
}

main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exit(1);
});
