#!/usr/bin/env node
/**
 * One-tick runner for 「探针｜Ula 巡检哨兵」 (every 20 min via cron + post-deploy):
 * 1. Runs real headless Chrome + HTTP probe (ula-patrol-probe.mjs)
 * 2. Records the verified result directly into Sentinel's Yulor Specialist ledger
 *    via POST /v1/lmc/specialists/admin/<SENTINEL_ID>/record-run
 * 3. If any check fails, escalates deduplicated evidence to Zhishui (止水) for QA verdict & DevLine bug filing.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const YULOR_BASE = (process.env.ULA_PATROL_YULOR_URL || 'http://127.0.0.1:4193').replace(/\/+$/, '');
const SENTINEL_ID = process.env.ULA_PATROL_SENTINEL_ID || 'sp_e51dadf0de60';
const PATROL_DIR = '/opt/yulor-patrol';

function readDeviceToken() {
    const keyPath = process.env.YULOR_ACCESS_KEY_PATH || join(homedir(), '.lmc', 'agent', 'access.key');
    const raw = JSON.parse(readFileSync(keyPath, 'utf8'));
    if (!raw?.token) throw new Error(`No token in ${keyPath}`);
    return String(raw.token);
}

async function main() {
    const startedAt = Date.now();
    let probeStdout = '';
    try {
        probeStdout = execFileSync(process.execPath, [join(PATROL_DIR, 'ula-patrol-probe.mjs')], {
            encoding: 'utf8',
            timeout: 45_000,
        });
    } catch (err) {
        probeStdout = String(err?.stdout || '').trim();
        if (!probeStdout) throw err;
    }

    const report = JSON.parse(probeStdout);
    const completedAt = Date.now();
    const token = readDeviceToken();

    let escalationNote = '';
    if (!report.ok && Array.isArray(report.failures) && report.failures.length > 0) {
        const tmpFile = `/tmp/ula-probe-${startedAt}.json`;
        writeFileSync(tmpFile, JSON.stringify(report), 'utf8');
        try {
            const escOut = execFileSync(process.execPath, [join(PATROL_DIR, 'escalate-to-zhishui.mjs'), '--report-file', tmpFile], {
                encoding: 'utf8',
                timeout: 20_000,
            }).trim();
            escalationNote = ` | 上报止水：${escOut}`;
        } catch (err) {
            escalationNote = ` | 上报止水失败：${String(err?.message || err).slice(0, 120)}`;
        } finally {
            try { rmSync(tmpFile, { force: true }); } catch {}
        }
    }

    const triggerLabel = process.argv.includes('--post-deploy') ? '发版后自动实测巡检' : '每 20 分钟例行实测巡检';
    const summary = report.ok
        ? `巡检全绿（${report.passed}/${report.total} 项通过）：中心服务、无头浏览器前端渲染、星枢工作台、产研线接口与 6 份 AI Partner 考核报告均正常。`
        : `发现 ${report.failed}/${report.total} 项异常：${report.failures.map((f) => `[${f.severity}] ${f.title} (${f.evidence})`).join('；')}${escalationNote}`;

    const recRes = await fetch(`${YULOR_BASE}/v1/lmc/specialists/admin/${encodeURIComponent(SENTINEL_ID)}/record-run`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            status: report.ok ? 'completed' : 'failed',
            triggerKind: 'schedule',
            triggeredByName: triggerLabel,
            title: report.ok ? `探针巡检全绿（${report.passed}/${report.total}）` : `探针发现 ${report.failed} 项异常`,
            summary: summary.slice(0, 1550),
            ...(report.ok ? {} : { error: report.failures.map((f) => `${f.id}: ${f.evidence}`).join('; ').slice(0, 480) }),
            startedAt,
            completedAt,
            idempotencyKey: `sentinel-${Math.floor(startedAt / 60_000)}`,
        }),
    });
    const recJson = await recRes.json().catch(() => ({}));
    if (!recRes.ok) {
        throw new Error(`record-run failed: HTTP ${recRes.status} ${JSON.stringify(recJson)}`);
    }
    console.log(JSON.stringify({ ok: report.ok, passed: report.passed, total: report.total, runId: recJson.run?.id, recordedStatus: recJson.run?.status }));
}

main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exit(1);
});
