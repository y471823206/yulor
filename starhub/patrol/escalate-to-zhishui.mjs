#!/usr/bin/env node
/**
 * Escalate real patrol failures from Sentinel (探针) to Zhishui (止水, QA Specialist)
 * for human-grade bug verdict & DevLine filing.
 *
 * Includes two anti-spam guards:
 * 1. Deduplicates against open bugs in StarHub DevLine (GET /api/dev/items?projectId=99starhub).
 * 2. 60-minute local cooldown per failure fingerprint so repeated 20-min checks don't spam Zhishui.
 *
 * Usage:
 *   node /opt/yulor-patrol/ula-patrol-probe.mjs | node /opt/yulor-patrol/escalate-to-zhishui.mjs
 *   # or pass --report-file /tmp/probe.json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const YULOR_BASE = (process.env.ULA_PATROL_YULOR_URL || 'http://127.0.0.1:4193').replace(/\/+$/, '');
const STARHUB_BASE = (process.env.ULA_PATROL_STARHUB_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const ZHISHUI_ID = process.env.ULA_PATROL_ZHISHUI_ID || 'sp_4120ec596b84';
const COOLDOWN_FILE = '/tmp/ula-patrol-escalated.json';
const COOLDOWN_MS = 60 * 60 * 1000;

function readDeviceToken() {
    const keyPath = process.env.YULOR_ACCESS_KEY_PATH || join(homedir(), '.lmc', 'agent', 'access.key');
    const raw = JSON.parse(readFileSync(keyPath, 'utf8'));
    if (!raw?.token) throw new Error(`No token found in ${keyPath}`);
    return String(raw.token);
}

function readCooldownState() {
    if (!existsSync(COOLDOWN_FILE)) return {};
    try { return JSON.parse(readFileSync(COOLDOWN_FILE, 'utf8')) || {}; } catch { return {}; }
}

async function readReportInput() {
    const idx = process.argv.indexOf('--report-file');
    if (idx >= 0 && process.argv[idx + 1]) {
        return JSON.parse(readFileSync(process.argv[idx + 1], 'utf8'));
    }
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function main() {
    const report = await readReportInput();
    const failures = Array.isArray(report?.failures) ? report.failures : [];
    if (failures.length === 0) {
        console.log(JSON.stringify({ ok: true, escalated: false, reason: 'no_failures' }));
        return;
    }

    // 1. Filter out failures already tracked as open bugs in StarHub DevLine
    let openBugDetails = [];
    try {
        const res = await fetch(`${STARHUB_BASE}/api/dev/items?projectId=99starhub`);
        if (res.ok) {
            const json = await res.json();
            openBugDetails = (json.items || [])
                .filter((x) => x.type === 'bug' && !['done', 'archived', 'rejected', 'closed', 'req_done', 'task_done'].includes(String(x.status || '')))
                .map((x) => `${x.title || ''}\n${x.detail || ''}`);
        }
    } catch {}

    const now = Date.now();
    const cooldown = readCooldownState();
    const freshFailures = failures.filter((f) => {
        const fp = String(f.id || 'unknown');
        if (openBugDetails.some((txt) => txt.includes(`[patrol:${fp}]`))) return false;
        const lastAt = Number(cooldown[fp] || 0);
        if (now - lastAt < COOLDOWN_MS) return false;
        return true;
    });

    if (freshFailures.length === 0) {
        console.log(JSON.stringify({ ok: true, escalated: false, reason: 'deduplicated_or_cooldown', totalFailures: failures.length }));
        return;
    }

    const token = readDeviceToken();
    const summaryLines = freshFailures.map((f, i) =>
        `${i + 1}. [${f.severity || 'P1'}] (${f.area}) ${f.title}\n   - fingerprint: ${f.id}\n   - evidence: ${f.evidence}`,
    ).join('\n');

    const prompt = [
        '【探针｜Ula 巡检哨兵异常上报 · 请止水复核裁决】',
        `巡检时间：${report.checkedAt || new Date().toISOString()}`,
        `实测结果：通过 ${report.passed ?? 0}/${report.total ?? 0}，新增异常 ${freshFailures.length} 项：`,
        '',
        summaryLines,
        '',
        '请你按《止水·QA 验收官》标准执行以下裁决：',
        '1. 逐项核实这是否属于真实 Bug（排除偶发网络抖动、重启窗口或预期行为，可运行 `node /opt/yulor-patrol/ula-patrol-probe.mjs` 复测确认）。',
        '2. 凡确认为**真实 Bug**的条目，务必调用以下命令行将其自动写入「星枢工作台 · 产研线」（已内置防重）：',
        '   `node /opt/yulor-patrol/file-starhub-bug.mjs --fingerprint "<fingerprint>" --title "<人话标题，勿含引擎/会话/目录词>" --priority "<P0|P1|P2>" --detail "【探针实测】...\\n【止水裁决】..."`',
        '3. 完成后调用 `team_specialist(action="report_complete", ...)` 回传每项裁决结论以及在星枢产研线新建的工单编号（如 DEV-XXX）。',
    ].join('\n');

    const dispatchRes = await fetch(`${YULOR_BASE}/v1/lmc/specialists/${encodeURIComponent(ZHISHUI_ID)}/dispatch`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            title: `巡检异常复核：${freshFailures[0].title}`.slice(0, 120),
            prompt,
            contextSummary: `探针实测发现 ${freshFailures.length} 项新增异常，待止水裁决并写入星枢产研线`,
        }),
    });
    const dispatchJson = await dispatchRes.json().catch(() => ({}));
    if (!dispatchRes.ok) {
        throw new Error(`Dispatch to Zhishui failed: HTTP ${dispatchRes.status} ${JSON.stringify(dispatchJson)}`);
    }

    for (const f of freshFailures) {
        cooldown[String(f.id || 'unknown')] = now;
    }
    writeFileSync(COOLDOWN_FILE, JSON.stringify(cooldown, null, 2), 'utf8');
    console.log(JSON.stringify({ ok: true, escalated: true, zhishuiRunId: dispatchJson.run?.id, count: freshFailures.length }));
}

main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exit(1);
});
