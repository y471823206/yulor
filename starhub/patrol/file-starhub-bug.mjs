#!/usr/bin/env node
/**
 * Deduplicated Bug filer into StarHub Workbench DevLine (POST /api/dev/items).
 * Called by Zhishui (QA) after confirming a real bug from Sentinel patrol evidence.
 *
 * Usage:
 *   node file-starhub-bug.mjs \
 *     --fingerprint "partner-report-qiwu" \
 *     --title "齐物的上岗证考核报告打开为空白页" \
 *     --priority P1 \
 *     --detail "【探针实测】...\n【止水裁决】..."
 */
const STARHUB_BASE = (process.env.ULA_PATROL_STARHUB_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const PROJECT_ID = process.env.ULA_PATROL_PROJECT_ID || '99starhub';

function parseArgs(argv) {
    const out = { fingerprint: '', title: '', priority: 'P1', detail: '' };
    for (let i = 0; i < argv.length; i += 1) {
        const k = argv[i];
        if (k === '--fingerprint' && argv[i + 1]) out.fingerprint = argv[++i].trim();
        else if (k === '--title' && argv[i + 1]) out.title = argv[++i].trim();
        else if (k === '--priority' && argv[i + 1]) out.priority = argv[++i].trim().toUpperCase();
        else if (k === '--detail' && argv[i + 1]) out.detail = argv[++i].trim();
    }
    return out;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.title) {
        console.error('Missing --title');
        process.exit(1);
    }
    const fpTag = args.fingerprint ? `[patrol:${args.fingerprint}]` : '';
    const detailWithTag = [fpTag, args.detail].filter(Boolean).join('\n').slice(0, 1950);

    // 1. Check existing open bugs for deduplication
    const listRes = await fetch(`${STARHUB_BASE}/api/dev/items?projectId=${encodeURIComponent(PROJECT_ID)}`);
    if (!listRes.ok) {
        throw new Error(`GET /api/dev/items failed: HTTP ${listRes.status}`);
    }
    const listJson = await listRes.json();
    const openItems = (listJson.items || []).filter((item) =>
        item.type === 'bug'
        && !['done', 'archived', 'rejected', 'closed', 'req_done', 'task_done'].includes(String(item.status || '')),
    );

    if (fpTag) {
        const dup = openItems.find((item) => String(item.detail || '').includes(fpTag) || item.title === args.title);
        if (dup) {
            console.log(JSON.stringify({ ok: true, deduplicated: true, existingCode: dup.code, title: dup.title }));
            return;
        }
    }

    // 2. Create Bug card in StarHub DevLine
    const createRes = await fetch(`${STARHUB_BASE}/api/dev/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            projectId: PROJECT_ID,
            type: 'bug',
            priority: ['P0', 'P1', 'P2'].includes(args.priority) ? args.priority : 'P1',
            title: args.title.slice(0, 120),
            detail: detailWithTag,
        }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !created.ok) {
        throw new Error(`POST /api/dev/items failed: HTTP ${createRes.status} ${JSON.stringify(created)}`);
    }
    console.log(JSON.stringify({ ok: true, deduplicated: false, code: created.item?.code, title: created.item?.title }));
}

main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exit(1);
});
