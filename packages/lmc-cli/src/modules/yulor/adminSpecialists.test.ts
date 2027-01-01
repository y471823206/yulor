import { describe, expect, it, vi } from 'vitest';
import { GROUP_BOT_EXCLUDED_TOOL_NAMES, startHappyServer } from '@/claude/utils/startHappyServer';
import { SPECIALIST_EXCLUDED_TOOL_NAMES } from './specialistRuntime';
import { runAdminManageSpecialists, type YulorToolPort } from './tools';

describe('admin_manage_specialists tool', () => {
    const sampleRoster = [
        {
            id: 'sp_chaoche0001',
            slug: 'chaoche',
            name: '朝彻',
            role: '内容主笔',
            execution: {
                machineId: 'mach_1',
                directory: '/srv/content',
                allowedMarketplaceItemIds: [
                    'skill-starhub-khazix-writer',
                    'host-skill-geek-skills-wechat-article-writer',
                    'skill-starhub-wechat-writer',
                    'skill-starhub-story-to-value',
                    'keep-me-mcp',
                ],
            },
        },
        {
            id: 'sp_radar000002',
            slug: 'radar',
            name: '雷达',
            role: '选题情报',
            execution: {
                machineId: 'mach_1',
                directory: '/srv/radar',
                allowedMarketplaceItemIds: [],
            },
        },
    ];

    function makeAdminPort(overrides?: Partial<YulorToolPort>) {
        const calls: Array<{ method: string; path: string; body?: unknown }> = [];
        const marketplaceRequest = vi.fn(async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
            calls.push({ method, path, body });
            if (method === 'GET' && path === '/v1/lmc/specialists') {
                return { specialists: sampleRoster };
            }
            if (method === 'GET' && path === '/v1/lmc/specialists/admin/options') {
                return { machines: [{ id: 'mach_1', name: 'Host' }], marketplaceItems: [{ id: 'team-skill-wechat-article-v8-545e5fb6', kind: 'skill' }] };
            }
            if (method === 'POST' && path === '/v1/lmc/specialists/admin') {
                return { specialist: { id: 'sp_created0001', ...(body as Record<string, unknown>) } };
            }
            if (method === 'PATCH' && path.startsWith('/v1/lmc/specialists/admin/')) {
                return { specialist: { id: path.split('/').pop(), ...(body as Record<string, unknown>) } };
            }
            if (method === 'DELETE' && path.startsWith('/v1/lmc/specialists/admin/')) {
                return { ok: true };
            }
            if (method === 'POST' && path.endsWith('/run-schedule-now')) {
                return { run: { id: 'sr_testrun000001', status: 'running' } };
            }
            return { ok: true };
        });
        const port = {
            sessionId: 'sess_admin_1',
            actorRole: 'admin' as const,
            isSharedRuntime: false,
            marketplaceRequest,
            ...overrides,
        } as unknown as YulorToolPort;
        return { port, calls, marketplaceRequest };
    }

    it('supports list, get by name/id, options, create, update, delete, and run_schedule_now', async () => {
        const { port, calls } = makeAdminPort();

        const listRes = await runAdminManageSpecialists(port, { action: 'list' });
        expect(listRes.isError).toBe(false);
        expect(JSON.parse(listRes.text).specialists).toHaveLength(2);

        const getRes = await runAdminManageSpecialists(port, { action: 'get', query: '朝彻' });
        expect(getRes.isError).toBe(false);
        expect(JSON.parse(getRes.text).specialist.id).toBe('sp_chaoche0001');

        const optsRes = await runAdminManageSpecialists(port, { action: 'options' });
        expect(optsRes.isError).toBe(false);
        expect(JSON.parse(optsRes.text).machines[0].id).toBe('mach_1');

        const createRes = await runAdminManageSpecialists(port, {
            action: 'create',
            payload: { name: '新专员', role: '测试', duty: '巡检', execution: { machineId: 'mach_1', directory: '/srv/a' } },
        });
        expect(createRes.isError).toBe(false);
        expect(calls.some((c) => c.method === 'POST' && c.path === '/v1/lmc/specialists/admin')).toBe(true);

        const updateRes = await runAdminManageSpecialists(port, {
            action: 'update',
            query: '朝彻',
            payload: { duty: '公众号深度写作与去 AI 味润色' },
        });
        expect(updateRes.isError).toBe(false);
        expect(calls.some((c) => c.method === 'PATCH' && c.path === '/v1/lmc/specialists/admin/sp_chaoche0001')).toBe(true);

        const runNowRes = await runAdminManageSpecialists(port, { action: 'run_schedule_now', query: 'radar' });
        expect(runNowRes.isError).toBe(false);
        expect(calls.some((c) => c.method === 'POST' && c.path === '/v1/lmc/specialists/admin/sp_radar000002/run-schedule-now')).toBe(true);

        // delete requires explicit specialist_id
        const badDel = await runAdminManageSpecialists(port, { action: 'delete', query: '朝彻' });
        expect(badDel.isError).toBe(true);

        const delRes = await runAdminManageSpecialists(port, { action: 'delete', specialist_id: 'sp_chaoche0001' });
        expect(delRes.isError).toBe(false);
        expect(calls.some((c) => c.method === 'DELETE' && c.path === '/v1/lmc/specialists/admin/sp_chaoche0001')).toBe(true);
    });

    it('updates specialist capabilities incrementally with before/after diff and supports full replacement', async () => {
        const { port, calls } = makeAdminPort();

        const res = await runAdminManageSpecialists(port, {
            action: 'update_capabilities',
            query: '朝彻',
            remove_item_ids: [
                'skill-starhub-khazix-writer',
                'host-skill-geek-skills-wechat-article-writer',
                'skill-starhub-wechat-writer',
                'skill-starhub-story-to-value',
            ],
            add_item_ids: [
                'team-skill-wechat-article-v8-545e5fb6',
                'team-skill-ai-humanizer-zh-e71f3709',
            ],
        });
        expect(res.isError).toBe(false);
        const parsed = JSON.parse(res.text);
        expect(parsed.afterItemIds).toEqual([
            'keep-me-mcp',
            'team-skill-wechat-article-v8-545e5fb6',
            'team-skill-ai-humanizer-zh-e71f3709',
        ]);
        expect(parsed.added).toEqual([
            'team-skill-wechat-article-v8-545e5fb6',
            'team-skill-ai-humanizer-zh-e71f3709',
        ]);
        expect(parsed.removed).toEqual([
            'skill-starhub-khazix-writer',
            'host-skill-geek-skills-wechat-article-writer',
            'skill-starhub-wechat-writer',
            'skill-starhub-story-to-value',
        ]);
        expect(calls.at(-1)).toEqual({
            method: 'PATCH',
            path: '/v1/lmc/specialists/admin/sp_chaoche0001',
            body: {
                execution: {
                    allowedMarketplaceItemIds: [
                        'keep-me-mcp',
                        'team-skill-wechat-article-v8-545e5fb6',
                        'team-skill-ai-humanizer-zh-e71f3709',
                    ],
                },
            },
        });

        // Mixing set_item_ids with add/remove is rejected
        const badMix = await runAdminManageSpecialists(port, {
            action: 'update_capabilities',
            specialist_id: 'sp_chaoche0001',
            set_item_ids: ['a'],
            add_item_ids: ['b'],
        });
        expect(badMix.isError).toBe(true);

        // Full replacement with empty array (inherit host bundle) works
        const clearRes = await runAdminManageSpecialists(port, {
            action: 'update_capabilities',
            specialist_id: 'sp_chaoche0001',
            set_item_ids: [],
        });
        expect(clearRes.isError).toBe(false);
        expect(JSON.parse(clearRes.text).afterItemIds).toEqual([]);
    });

    it('enforces admin-only, non-specialist, and non-group-bot security boundaries', async () => {
        const { port: memberPort, marketplaceRequest: memberReq } = makeAdminPort({ actorRole: 'member' });
        const memberRes = await runAdminManageSpecialists(memberPort, { action: 'list' });
        expect(memberRes.isError).toBe(true);
        expect(memberReq).not.toHaveBeenCalled();

        const { port: sharedPort, marketplaceRequest: sharedReq } = makeAdminPort({ isSharedRuntime: true });
        const sharedRes = await runAdminManageSpecialists(sharedPort, { action: 'list' });
        expect(sharedRes.isError).toBe(true);
        expect(sharedReq).not.toHaveBeenCalled();

        process.env.LMC_SPECIALIST_ID = 'sp_chaoche0001';
        try {
            const { port: specPort, marketplaceRequest: specReq } = makeAdminPort();
            const specRes = await runAdminManageSpecialists(specPort, { action: 'list' });
            expect(specRes.isError).toBe(true);
            expect(specReq).not.toHaveBeenCalled();
        } finally {
            delete process.env.LMC_SPECIALIST_ID;
        }

        expect(SPECIALIST_EXCLUDED_TOOL_NAMES.has('admin_manage_specialists')).toBe(true);
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('admin_manage_specialists')).toBe(true);

        const adminSrv = await startHappyServer(
            { sessionId: 'sess_admin_srv' } as any,
            undefined,
            undefined,
            { cwd: '/tmp', machineId: 'test', actorRole: 'admin' },
        );
        try {
            expect(adminSrv.toolNames).toContain('admin_manage_specialists');
        } finally {
            adminSrv.stop();
        }

        const memberSrv = await startHappyServer(
            { sessionId: 'sess_member_srv' } as any,
            undefined,
            undefined,
            { cwd: '/tmp', machineId: 'test', actorRole: 'member' },
        );
        try {
            expect(memberSrv.toolNames).not.toContain('admin_manage_specialists');
        } finally {
            memberSrv.stop();
        }
    });
});
