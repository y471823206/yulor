import type { YulorToolPort, YulorToolResponse } from './tools';

export interface AdminManageSpecialistsArgs {
    action:
        | 'list'
        | 'get'
        | 'options'
        | 'create'
        | 'update'
        | 'update_capabilities'
        | 'delete'
        | 'run_schedule_now';
    specialist_id?: string;
    query?: string;
    payload?: Record<string, unknown>;
    add_item_ids?: string[];
    remove_item_ids?: string[];
    set_item_ids?: string[];
}

interface SpecialistRosterItem {
    id: string;
    slug?: string;
    name?: string;
    execution?: {
        allowedMarketplaceItemIds?: string[];
        [key: string]: unknown;
    };
    [key: string]: unknown;
}

interface SpecialistRosterResponse {
    specialists?: SpecialistRosterItem[];
    [key: string]: unknown;
}

function dedupeStrings(items: string[] | undefined): string[] {
    if (!Array.isArray(items)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

async function resolveSpecialistFromRoster(
    port: YulorToolPort,
    specialistId?: string,
    query?: string,
): Promise<{ ok: true; specialist: SpecialistRosterItem } | { ok: false; error: string }> {
    const res = await port.marketplaceRequest!('GET', '/v1/lmc/specialists') as SpecialistRosterResponse;
    const list = Array.isArray(res?.specialists) ? res.specialists : [];

    const id = specialistId?.trim();
    if (id) {
        const found = list.find((s) => s.id === id);
        if (!found) {
            return { ok: false, error: `Digital Specialist "${id}" not found.` };
        }
        return { ok: true, specialist: found };
    }

    const q = query?.trim().toLowerCase();
    if (!q) {
        return { ok: false, error: 'Provide specialist_id (or query matching specialist name/slug).' };
    }

    const exact = list.filter((s) =>
        s.slug?.toLowerCase() === q || s.name?.toLowerCase() === q,
    );
    if (exact.length === 1) {
        return { ok: true, specialist: exact[0] };
    }
    if (exact.length > 1) {
        const matches = exact.map((s) => `${s.name ?? s.id} (${s.id})`).join(', ');
        return { ok: false, error: `Multiple Digital Specialists matched "${query}": ${matches}. Specify specialist_id.` };
    }

    const partial = list.filter((s) =>
        s.slug?.toLowerCase().includes(q) || s.name?.toLowerCase().includes(q),
    );
    if (partial.length === 1) {
        return { ok: true, specialist: partial[0] };
    }
    if (partial.length > 1) {
        const matches = partial.map((s) => `${s.name ?? s.id} (${s.id})`).join(', ');
        return { ok: false, error: `Multiple Digital Specialists matched "${query}": ${matches}. Specify specialist_id.` };
    }

    return { ok: false, error: `No Digital Specialist matched "${query}". Call action="list" to inspect available specialists.` };
}

export async function executeAdminManageSpecialists(
    port: YulorToolPort,
    args: AdminManageSpecialistsArgs,
    helpers: {
        assertAdminGovernance: (port: YulorToolPort, toolLabel: string) => YulorToolResponse | null;
        compactJson: (data: unknown) => string;
        extractHttpError: (error: unknown, fallback: string) => string;
    },
): Promise<YulorToolResponse> {
    if (!port.marketplaceRequest) {
        return { isError: true, text: 'admin_manage_specialists is unavailable because server HTTP transport is not configured.' };
    }
    const blocked = helpers.assertAdminGovernance(port, 'admin_manage_specialists');
    if (blocked) return blocked;
    if (process.env.LMC_SPECIALIST_ID?.trim()) {
        return { isError: true, text: 'Refused: a running Digital Specialist session cannot manage Digital Specialists.' };
    }

    try {
        switch (args.action) {
            case 'list': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/specialists');
                return { isError: false, text: helpers.compactJson(res) };
            }
            case 'get': {
                const resolved = await resolveSpecialistFromRoster(port, args.specialist_id, args.query);
                if (!resolved.ok) return { isError: true, text: resolved.error };
                return { isError: false, text: helpers.compactJson({ specialist: resolved.specialist }) };
            }
            case 'options': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/specialists/admin/options');
                return { isError: false, text: helpers.compactJson(res) };
            }
            case 'create': {
                if (!args.payload || typeof args.payload !== 'object' || Array.isArray(args.payload)) {
                    return { isError: true, text: 'create requires payload (name, role, duty, execution: { machineId, directory, ... }, etc.). Call action="options" first to inspect valid machines, members, and marketplace item IDs.' };
                }
                const res = await port.marketplaceRequest('POST', '/v1/lmc/specialists/admin', args.payload);
                return { isError: false, text: helpers.compactJson(res) };
            }
            case 'update': {
                if (!args.payload || typeof args.payload !== 'object' || Array.isArray(args.payload)) {
                    return { isError: true, text: 'update requires payload (partial fields matching SpecialistUpdateInputSchema).' };
                }
                let id = args.specialist_id?.trim();
                if (!id) {
                    const resolved = await resolveSpecialistFromRoster(port, undefined, args.query);
                    if (!resolved.ok) return { isError: true, text: resolved.error };
                    id = resolved.specialist.id;
                }
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/specialists/admin/${encodeURIComponent(id)}`,
                    args.payload,
                );
                return { isError: false, text: helpers.compactJson(res) };
            }
            case 'update_capabilities': {
                const hasSet = args.set_item_ids !== undefined;
                const hasAdd = Array.isArray(args.add_item_ids) && args.add_item_ids.length > 0;
                const hasRemove = Array.isArray(args.remove_item_ids) && args.remove_item_ids.length > 0;
                if (hasSet && (hasAdd || hasRemove)) {
                    return { isError: true, text: 'update_capabilities cannot combine set_item_ids with add_item_ids/remove_item_ids.' };
                }
                if (!hasSet && !hasAdd && !hasRemove) {
                    return { isError: true, text: 'update_capabilities requires at least one of add_item_ids, remove_item_ids, or set_item_ids.' };
                }
                const resolved = await resolveSpecialistFromRoster(port, args.specialist_id, args.query);
                if (!resolved.ok) return { isError: true, text: resolved.error };

                const current = resolved.specialist;
                const beforeItemIds = dedupeStrings(current.execution?.allowedMarketplaceItemIds);
                let afterItemIds: string[];
                if (hasSet) {
                    afterItemIds = dedupeStrings(args.set_item_ids);
                } else {
                    const removeSet = new Set(dedupeStrings(args.remove_item_ids));
                    const addList = dedupeStrings(args.add_item_ids);
                    afterItemIds = beforeItemIds.filter((id) => !removeSet.has(id));
                    const afterSet = new Set(afterItemIds);
                    for (const itemId of addList) {
                        if (!afterSet.has(itemId)) {
                            afterSet.add(itemId);
                            afterItemIds.push(itemId);
                        }
                    }
                }
                const beforeSet = new Set(beforeItemIds);
                const afterSet = new Set(afterItemIds);
                const added = afterItemIds.filter((id) => !beforeSet.has(id));
                const removed = beforeItemIds.filter((id) => !afterSet.has(id));

                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/specialists/admin/${encodeURIComponent(current.id)}`,
                    { execution: { allowedMarketplaceItemIds: afterItemIds } },
                ) as Record<string, unknown>;
                return {
                    isError: false,
                    text: helpers.compactJson({
                        ...res,
                        beforeItemIds,
                        afterItemIds,
                        added,
                        removed,
                    }),
                };
            }
            case 'delete': {
                const id = args.specialist_id?.trim();
                if (!id) {
                    return { isError: true, text: 'delete requires an explicit specialist_id (sp_*).' };
                }
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/specialists/admin/${encodeURIComponent(id)}`,
                );
                return { isError: false, text: helpers.compactJson(res) };
            }
            case 'run_schedule_now': {
                let id = args.specialist_id?.trim();
                if (!id) {
                    const resolved = await resolveSpecialistFromRoster(port, undefined, args.query);
                    if (!resolved.ok) return { isError: true, text: resolved.error };
                    id = resolved.specialist.id;
                }
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/specialists/admin/${encodeURIComponent(id)}/run-schedule-now`,
                    {},
                );
                return { isError: false, text: helpers.compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported admin_manage_specialists action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `admin_manage_specialists failed: ${helpers.extractHttpError(error, 'Unknown error')}` };
    }
}
