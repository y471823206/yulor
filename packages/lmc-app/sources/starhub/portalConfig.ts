import * as React from 'react';
import { apiSocket } from '@/sync/apiSocket';

export interface StarhubPortalConfig {
    siteUrl: string;
    siteExternal: boolean;
    siteLabel: string;
    workbenchEnabled: boolean;
    workbenchUrl: string | null;
    workbenchLabel: string;
    workbenchUpstreamConfigured: boolean;
}

const DEFAULT_CONFIG: StarhubPortalConfig = {
    siteUrl: '/starhub-site/',
    siteExternal: false,
    siteLabel: '久承星官网',
    workbenchEnabled: false,
    workbenchUrl: null,
    workbenchLabel: '星枢工作台',
    workbenchUpstreamConfigured: false,
};

let cachedConfig: StarhubPortalConfig | null = null;
let inflight: Promise<StarhubPortalConfig> | null = null;

export function isStarhubSitePath(pathname: string | null | undefined): boolean {
    return /^\/site(?:\/|$)/.test(pathname ?? '');
}

export async function fetchStarhubPortalConfig(force = false): Promise<StarhubPortalConfig> {
    if (!force && cachedConfig) return cachedConfig;
    if (!force && inflight) return inflight;

    inflight = (async () => {
        try {
            const res = await apiSocket.request('/v1/starhub/portal-config');
            if (!res.ok) return cachedConfig ?? DEFAULT_CONFIG;
            const data = (await res.json()) as Partial<StarhubPortalConfig>;
            const next: StarhubPortalConfig = {
                siteUrl: typeof data.siteUrl === 'string' && data.siteUrl.trim() ? data.siteUrl.trim() : DEFAULT_CONFIG.siteUrl,
                siteExternal: Boolean(data.siteExternal),
                siteLabel: typeof data.siteLabel === 'string' && data.siteLabel.trim() ? data.siteLabel.trim() : DEFAULT_CONFIG.siteLabel,
                workbenchEnabled: Boolean(data.workbenchEnabled),
                workbenchUrl: typeof data.workbenchUrl === 'string' && data.workbenchUrl.trim() ? data.workbenchUrl.trim() : null,
                workbenchLabel: typeof data.workbenchLabel === 'string' && data.workbenchLabel.trim() ? data.workbenchLabel.trim() : DEFAULT_CONFIG.workbenchLabel,
                workbenchUpstreamConfigured: Boolean(data.workbenchUpstreamConfigured),
            };
            cachedConfig = next;
            return next;
        } catch {
            return cachedConfig ?? DEFAULT_CONFIG;
        } finally {
            inflight = null;
        }
    })();

    return inflight;
}

export function useStarhubPortalConfig(): { config: StarhubPortalConfig; loading: boolean; refresh: () => void } {
    const [config, setConfig] = React.useState<StarhubPortalConfig>(cachedConfig ?? DEFAULT_CONFIG);
    const [loading, setLoading] = React.useState<boolean>(!cachedConfig);

    const load = React.useCallback((force: boolean) => {
        setLoading(true);
        void fetchStarhubPortalConfig(force).then((next) => {
            setConfig(next);
            setLoading(false);
        });
    }, []);

    React.useEffect(() => {
        load(false);
    }, [load]);

    const refresh = React.useCallback(() => load(true), [load]);
    return { config, loading, refresh };
}
