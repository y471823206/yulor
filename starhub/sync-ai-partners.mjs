#!/usr/bin/env node
/**
 * Sync StarHub AI Partner built-in dossiers (SOUL.md, golden-page.md,
 * onboarding-dossier.json, memory.json, profile.json) into Yulor.
 *
 * Usage:
 *   # Dry-run preview (read-only)
 *   node starhub/sync-ai-partners.mjs --dry-run
 *
 *   # Push via Yulor Admin HTTP API (after deploying updated Yulor server)
 *   node starhub/sync-ai-partners.mjs --url https://ai.99starhub.com --token <ADMIN_TOKEN>
 *
 *   # Or patch a local lmc-specialists.json file directly (creates .bak backup first)
 *   node starhub/sync-ai-partners.mjs --file /path/to/lmc-specialists.json
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_SOURCE = 'D:\\dev-projects\\starhub\\data\\teammates';
const VALID_GRADES = new Set(['S', 'A+', 'A', 'B+', 'B', 'C']);

function parseArgs(argv) {
    const opts = {
        source: DEFAULT_SOURCE,
        dryRun: false,
        url: process.env.YULOR_URL || '',
        token: process.env.YULOR_TOKEN || '',
        file: '',
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--dry-run') opts.dryRun = true;
        else if (arg === '--source' && argv[i + 1]) opts.source = argv[++i];
        else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
        else if (arg === '--token' && argv[i + 1]) opts.token = argv[++i];
        else if (arg === '--file' && argv[i + 1]) opts.file = argv[++i];
    }
    return opts;
}

function readJsonSafe(filePath, fallback = null) {
    if (!existsSync(filePath)) return fallback;
    try {
        return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
        return fallback;
    }
}

function readTextSafe(filePath, maxChars = 30000) {
    if (!existsSync(filePath)) return '';
    try {
        const raw = readFileSync(filePath, 'utf8').replace(/\r\n?/g, '\n').trim();
        return raw.length <= maxChars ? raw : raw.slice(0, maxChars - 1) + '…';
    } catch {
        return '';
    }
}

function stableMemoryId(slug, text, index) {
    const hash = createHash('sha256').update(`${slug}:${text}`).digest('hex').slice(0, 12);
    return `pm_${hash || index}`;
}

function deriveCertStatus(profile, dossier) {
    const statusText = String(profile?.status || dossier?.gradeLabel || '').trim();
    if (statusText.includes('试用') || statusText.includes('观察')) return 'probation';
    if (profile?.certified === true || dossier?.grade) return 'certified';
    return 'uncertified';
}

function loadStarhubPartners(sourceDir) {
    if (!existsSync(sourceDir)) {
        throw new Error(`StarHub teammates directory not found: ${sourceDir}`);
    }
    const entries = readdirSync(sourceDir);
    const partners = [];

    for (const slug of entries) {
        const dir = join(sourceDir, slug);
        if (!statSync(dir).isDirectory()) continue;
        const profile = readJsonSafe(join(dir, 'profile.json'), {});
        const dossier = readJsonSafe(join(dir, 'onboarding-dossier.json'), null);
        const rawMemories = readJsonSafe(join(dir, 'memory.json'), []);
        const soul = readTextSafe(join(dir, 'SOUL.md'));
        const goldenPage = readTextSafe(join(dir, 'golden-page.md')) || (typeof profile?.goldenDoc === 'string' ? profile.goldenDoc.trim() : '');

        const memories = Array.isArray(rawMemories)
            ? rawMemories
                .map((item, idx) => {
                    const text = typeof item === 'string' ? item.trim() : String(item?.text ?? '').trim();
                    if (!text) return null;
                    const parsedTs = item?.t ? Date.parse(String(item.t)) : NaN;
                    return {
                        id: stableMemoryId(slug, text, idx),
                        text: text.slice(0, 600),
                        createdAt: Number.isFinite(parsedTs) && parsedTs > 0 ? Math.floor(parsedTs) : Date.now(),
                    };
                })
                .filter(Boolean)
                .slice(0, 100)
            : [];

        const rawGrade = String(dossier?.grade || profile?.grade || '').trim();
        const grade = VALID_GRADES.has(rawGrade) ? rawGrade : undefined;
        const certStatus = deriveCertStatus(profile, dossier);
        const partnerNo = String(dossier?.partnerNo || profile?.partnerNo || '').trim() || undefined;
        const gradeLabel = String(dossier?.gradeLabel || profile?.gradeLabel || profile?.status || '').trim() || undefined;
        const reportUrl = String(dossier?.reportHtmlUrl || profile?.reportHtmlUrl || '').trim() || undefined;

        const exam = dossier?.exam?.title
            ? {
                title: String(dossier.exam.title).trim().slice(0, 200),
                ...(dossier.exam.method ? { method: String(dossier.exam.method).trim().slice(0, 500) } : {}),
                ...(dossier.exam.withoutPartner?.verdict
                    ? { withoutPartnerVerdict: String(dossier.exam.withoutPartner.verdict).trim().slice(0, 800) }
                    : {}),
                ...(dossier.exam.withPartner?.verdict
                    ? { withPartnerVerdict: String(dossier.exam.withPartner.verdict).trim().slice(0, 800) }
                    : {}),
                ...(Array.isArray(dossier.exam.withPartner?.highlights)
                    ? { highlights: dossier.exam.withPartner.highlights.map((h) => String(h).trim().slice(0, 240)).filter(Boolean).slice(0, 8) }
                    : {}),
            }
            : null;

        const certification = (dossier || profile?.certified || partnerNo || grade)
            ? {
                status: certStatus,
                ...(partnerNo ? { partnerNo } : {}),
                ...(grade ? { grade } : {}),
                ...(gradeLabel ? { gradeLabel } : {}),
                ...(dossier?.gradeNote ? { gradeNote: String(dossier.gradeNote).trim().slice(0, 1000) } : {}),
                ...(dossier?.ownerVerdict ? { ownerVerdict: String(dossier.ownerVerdict).trim().slice(0, 300) } : {}),
                ...(dossier?.onboardedAt ? { certifiedAt: String(dossier.onboardedAt).trim().slice(0, 32) } : {}),
                ...(reportUrl ? { reportUrl } : {}),
                ...(exam ? { exam } : {}),
            }
            : null;

        const partnerPayload = {
            source: String(profile?.source || 'starhub-sync').trim().slice(0, 80),
            ...(dossier?.epigraph ? { epigraph: String(dossier.epigraph).trim().slice(0, 240) } : {}),
            ...(dossier?.slogan ? { slogan: String(dossier.slogan).trim().slice(0, 120) } : {}),
            ...(soul ? { soul } : {}),
            ...(goldenPage ? { goldenPage } : {}),
            ...(memories.length > 0 ? { memories } : {}),
            ...(certification ? { certification } : {}),
        };

        partners.push({
            slug,
            name: String(profile?.name || dossier?.name || slug).trim(),
            role: String(profile?.role || dossier?.title || '').trim(),
            partner: partnerPayload,
        });
    }

    return partners;
}

function matchSpecialist(specialists, item) {
    const slugLower = item.slug.toLowerCase();
    const nameLower = item.name.toLowerCase();
    return specialists.find((s) =>
        String(s.slug || '').toLowerCase() === slugLower
        || String(s.name || '').toLowerCase() === nameLower
        || String(s.name || '').toLowerCase().startsWith(nameLower + '｜')
        || String(s.name || '').toLowerCase().startsWith(nameLower + '|'),
    );
}

async function syncViaHttp(url, token, starhubPartners) {
    const origin = url.replace(/\/+$/, '');
    const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
    };
    const listRes = await fetch(`${origin}/v1/lmc/specialists`, { headers });
    if (!listRes.ok) {
        throw new Error(`GET /v1/lmc/specialists failed: HTTP ${listRes.status}`);
    }
    const { specialists = [] } = await listRes.json();
    let updated = 0;
    const unmatched = [];

    for (const item of starhubPartners) {
        const target = matchSpecialist(specialists, item);
        if (!target) {
            unmatched.push(`${item.name} (${item.slug})`);
            continue;
        }
        const patchRes = await fetch(`${origin}/v1/lmc/specialists/admin/${encodeURIComponent(target.id)}`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ partner: item.partner }),
        });
        if (!patchRes.ok) {
            const errText = await patchRes.text();
            throw new Error(`PATCH ${target.name} (${target.id}) failed: HTTP ${patchRes.status} ${errText}`);
        }
        updated += 1;
        console.log(`[SYNCED] ${target.name} (${target.id}) <- ${item.slug} | cert=${item.partner.certification?.status || 'none'} grade=${item.partner.certification?.grade || '-'} mem=${item.partner.memories?.length || 0}`);
    }

    console.log(`\nDone: synced ${updated}/${starhubPartners.length} AI Partners.`);
    if (unmatched.length > 0) {
        console.log(`Unmatched in Yulor (not created automatically): ${unmatched.join(', ')}`);
    }
}

function syncViaFile(filePath, starhubPartners) {
    if (!existsSync(filePath)) {
        throw new Error(`Specialists store file not found: ${filePath}`);
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!Array.isArray(raw.specialists)) {
        throw new Error('Invalid lmc-specialists.json format: missing specialists array');
    }
    copyFileSync(filePath, `${filePath}.bak.${Date.now()}`);
    let updated = 0;
    const unmatched = [];

    for (const item of starhubPartners) {
        const target = matchSpecialist(raw.specialists, item);
        if (!target) {
            unmatched.push(`${item.name} (${item.slug})`);
            continue;
        }
        target.partner = item.partner;
        target.updatedAt = Date.now();
        updated += 1;
        console.log(`[MERGED] ${target.name} (${target.id}) <- ${item.slug} | cert=${item.partner.certification?.status || 'none'} grade=${item.partner.certification?.grade || '-'} mem=${item.partner.memories?.length || 0}`);
    }

    raw.updatedAt = Date.now();
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(raw, null, 2), 'utf8');
    renameSync(tmpPath, filePath);
    console.log(`\nDone: merged ${updated}/${starhubPartners.length} AI Partners into ${filePath}.`);
    if (unmatched.length > 0) {
        console.log(`Unmatched in file: ${unmatched.join(', ')}`);
    }
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const partners = loadStarhubPartners(opts.source);
    console.log(`Loaded ${partners.length} AI Partners from ${opts.source}:\n`);
    for (const p of partners) {
        const cert = p.partner.certification;
        console.log(
            `  - ${p.name} (${p.slug}) | ${cert?.partnerNo || 'NO.---'} | status=${cert?.status || 'uncertified'} | grade=${cert?.grade || '-'} | SOUL=${p.partner.soul?.length || 0} chars | Golden=${p.partner.goldenPage?.length || 0} chars | Memories=${p.partner.memories?.length || 0}`,
        );
    }

    if (opts.dryRun) {
        console.log('\n[DRY-RUN] No remote or local store modified.');
        return;
    }

    if (opts.file) {
        syncViaFile(opts.file, partners);
        return;
    }

    if (opts.url && opts.token) {
        await syncViaHttp(opts.url, opts.token, partners);
        return;
    }

    console.log('\nNo target specified. Pass --dry-run, --file <path>, or --url <origin> --token <jwt>.');
}

main().catch((err) => {
    console.error('[sync-ai-partners] ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
});
