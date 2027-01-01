import * as React from 'react';
import { useSession } from '@/sync/storage';
import { sessionCapabilities } from '@/sync/sessionCapabilities';
import {
    UnsupportedSavedImageError,
    getCachedMarkdownImage,
    getCachedSavedFileImage,
    loadMarkdownImage,
    loadSavedFileImage,
    parseMarkdownImageSource,
} from '@/utils/markdownImage';

type ImageState = { key: string; uri: string | null; status: 'loading' | 'ready' | 'failed' | 'unsupported' };

function resolveInitialImageState(
    key: string,
    source: ReturnType<typeof parseMarkdownImageSource>,
    sessionId: string | undefined,
    supported: boolean,
    attempt: number,
): ImageState {
    if (!source) return { key, uri: null, status: 'failed' };
    if (source.kind === 'uri') return { key, uri: source.uri, status: 'ready' };
    if (attempt === 0) {
        if (source.kind === 'saved-file') {
            const cached = getCachedSavedFileImage(source.id);
            if (cached) return { key, uri: cached, status: 'ready' };
        } else if (sessionId && supported) {
            const cached = getCachedMarkdownImage(sessionId, source.path, source.mime);
            if (cached) return { key, uri: cached, status: 'ready' };
        }
    }
    if (source.kind === 'file' && (!sessionId || !supported)) {
        return { key, uri: null, status: 'unsupported' };
    }
    return { key, uri: null, status: 'loading' };
}

/** Read local previews through their owning session or decrypt saved LMC assets; ignore late results after navigation. */
export function useMarkdownImage(url: string, sessionId?: string) {
    const source = React.useMemo(() => parseMarkdownImageSource(url), [url]);
    const session = useSession(sessionId || '');
    const supported = sessionCapabilities(session?.metadata).resourceFiles === true;
    const [attempt, setAttempt] = React.useState(0);
    const key = JSON.stringify([sessionId, url, attempt]);
    const initial = resolveInitialImageState(key, source, sessionId, supported, attempt);
    const [state, setState] = React.useState<ImageState>(initial);

    React.useEffect(() => {
        let active = true;
        const immediate = resolveInitialImageState(key, source, sessionId, supported, attempt);
        setState(immediate);
        if (immediate.status !== 'loading' || !source) return () => { active = false; };
        const forceRefresh = attempt > 0;
        if (source.kind === 'saved-file') {
            void loadSavedFileImage(source.id, { forceRefresh }).then(
                uri => { if (active) setState({ key, uri, status: 'ready' }); },
                error => {
                    if (active) {
                        setState({ key, uri: null, status: error instanceof UnsupportedSavedImageError ? 'unsupported' : 'failed' });
                    }
                },
            );
        } else if (sessionId && supported) {
            void loadMarkdownImage(sessionId, source.path, source.mime, { forceRefresh }).then(
                uri => { if (active) setState({ key, uri, status: 'ready' }); },
                () => { if (active) setState({ key, uri: null, status: 'failed' }); },
            );
        }
        return () => { active = false; };
    }, [source, sessionId, supported, key, attempt]);

    const current: ImageState = state.key === key ? state : initial;
    return {
        ...current,
        retry: () => setAttempt(value => value + 1),
        onError: () => setState(value => value.key === key ? { key, uri: null, status: 'failed' } : value),
    };
}
