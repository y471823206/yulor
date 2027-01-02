import { randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { allocateSessionSeqBatch, allocateUserSeq } from '@/storage/seq';
import { buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { lmcAuth } from '../auth';
import { encryptResourceJson } from '../access/resourceCrypto';
import { createClusterRun } from '../access/clusterDispatch';
import { resolveClusterAllowedEngines } from '../access/clusterRuntime';
import { withHumanAccountWhere } from './serviceAccount';
import type { SharedMachineEngine } from '../access/clusterRuntime';

const COOLDOWN_MS = 30 * 60 * 1000;
const recentEscalations = new Map<string, number>();

function pickIndependentRecoveryEngine(failedEngine: string | null | undefined, allowed: SharedMachineEngine[]): SharedMachineEngine | null {
    if (allowed.length === 0) return null;
    const failed = (failedEngine || '').toLowerCase();
    const order: SharedMachineEngine[] = failed === 'agy'
        ? ['codex', 'claude', 'agy']
        : failed === 'claude'
            ? ['codex', 'agy', 'claude']
            : ['claude', 'agy', 'codex'];
    for (const candidate of order) {
        if (allowed.includes(candidate)) return candidate;
    }
    return allowed[0] ?? null;
}

function pruneCooldowns(now: number): void {
    for (const [k, ts] of recentEscalations.entries()) {
        if (now - ts > COOLDOWN_MS) recentEscalations.delete(k);
    }
}

export async function escalateSpecialistFailureToCommander(input: {
    runId: string;
    specialistId: string;
    specialistName: string;
    failedEngine?: string | null;
    inputTitle: string;
    error?: string | null;
    summary?: string | null;
    recipientAccountIds: string[];
}): Promise<{ spawned: boolean; sessionId?: string; engine?: SharedMachineEngine; skippedReason?: string }> {
    const now = Date.now();
    pruneCooldowns(now);

    if (/星灵|星星/.test(input.specialistName) || /^星星(兜底|自愈)/.test(input.inputTitle)) {
        return { spawned: false, skippedReason: 'self_or_recovery_task' };
    }

    const dedupeKey = `${input.specialistId}::${input.inputTitle.trim().slice(0, 60)}`;
    const prev = recentEscalations.get(dedupeKey);
    if (prev && now - prev < COOLDOWN_MS) {
        return { spawned: false, skippedReason: 'cooldown_active' };
    }

    const recipients = [...new Set(input.recipientAccountIds)].filter(Boolean);
    if (recipients.length === 0) {
        return { spawned: false, skippedReason: 'no_recipients' };
    }

    const admin = await db.account.findFirst({
        where: withHumanAccountWhere({ id: { in: recipients }, enabled: true, role: 'admin' }),
        select: { id: true, role: true },
    });
    if (!admin) {
        return { spawned: false, skippedReason: 'no_admin_recipient' };
    }

    const allowedEngines = await resolveClusterAllowedEngines(admin.id);
    const engine = pickIndependentRecoveryEngine(input.failedEngine, allowedEngines);
    if (!engine) {
        return { spawned: false, skippedReason: 'no_allowed_engine' };
    }

    // Reserve cooldown before spawning to guarantee zero duplicate loops under concurrent failures
    recentEscalations.set(dedupeKey, now);

    const shortTitle = input.inputTitle.trim().slice(0, 36) || '专员任务';
    const sessionTitle = `星星兜底：${input.specialistName} 异常`;
    const created = await createClusterRun({
        actor: { userId: admin.id, role: 'admin' },
        sessionRole: 'interactive',
        request: {
            requestId: `spec-fail-${input.runId}`,
            engine,
            title: sessionTitle,
        },
    });

    const session = await db.session.findFirst({
        where: { id: created.sessionId, accountId: admin.id },
        select: { id: true, dataEncryptionKey: true },
    });
    if (!session || !session.dataEncryptionKey) {
        return { spawned: false, skippedReason: 'session_key_missing' };
    }

    const errDetail = (input.error || input.summary || '未知执行异常').trim().slice(0, 600);
    const promptText = [
        `【系统自动上报 · 专员执行异常（已自动唤醒星星总控兜底）】`,
        `- 异常专员：${input.specialistName}（ID: ${input.specialistId}）`,
        `- 运行单号：${input.runId}`,
        `- 原任务标题：${shortTitle}`,
        `- 原执行引擎：${input.failedEngine || '未知'}（当前救场已自动切换至独立引擎：${engine}）`,
        `- 报错原文：${errDetail}`,
        ``,
        `请作为久久的总控「星星」立刻接手处理：`,
        `1. 先判断这是瞬时抖动（如 OAuth 瞬断、服务重启 2 秒间隙、网络超时）还是必须久久动手的硬故障；`,
        `2. 若属瞬断或可恢复问题，直接检查当前服务是否已恢复，并用 team_specialist(action="dispatch", specialist_id="${input.specialistId}", ...) 重新派单一次或由你直接完成核查并结单，然后简短汇报结果；`,
        `3. 若属必须久久亲自操作的硬故障（如登录过期、余额耗尽），请在本对话里用 1 句人话说明原因和唯一需要她点的动作，不要重复派单。`,
    ].join('\n');

    const localKey = `spec-fail-${input.runId}-${randomUUID().slice(0, 8)}`;
    const record = {
        role: 'user' as const,
        localKey,
        content: { type: 'text' as const, text: promptText },
        meta: {
            sentFrom: 'system_specialist_failure_escalation',
            displayText: promptText,
        },
    };

    const ciphertext = await db.$transaction((tx) =>
        lmcAuth.withResourceKey(
            tx,
            { accountId: admin.id, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
            (key) => encryptResourceJson(key, record),
        ),
    );

    const message = await db.$transaction(async (tx) => {
        const [seq] = await allocateSessionSeqBatch(created.sessionId, 1, tx);
        return tx.sessionMessage.create({
            data: {
                sessionId: created.sessionId,
                localId: localKey,
                seq,
                content: { t: 'encrypted', c: ciphertext },
            },
        });
    });

    eventRouter.emitUpdate({
        userId: admin.id,
        payload: buildNewMessageUpdate(message, created.sessionId, await allocateUserSeq(admin.id), randomKeyNaked(12)),
        recipientFilter: { type: 'all-interested-in-session', sessionId: created.sessionId },
    });

    return { spawned: true, sessionId: created.sessionId, engine };
}
