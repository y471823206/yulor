import { readSessionResource } from './readSessionResource';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resolveFileImageMime } from '@/utils/lmc/fileKinds';
export {
    type ImageSource,
    isWindowsDrivePath,
    stripMarkdownImageTitle,
    parseMarkdownImageSource,
    isDirectImageDestination,
} from './markdownImageSource';

export class UnsupportedSavedImageError extends Error {
    constructor() {
        super('Saved file is not a supported image');
        this.name = 'UnsupportedSavedImageError';
    }
}

type ImageChunk = { success: boolean; content?: string; size?: number; revision?: string; nextOffset?: number | null };
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 48;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;

type CachedImageEntry = { uri: string; bytes: number; isBlobUrl: boolean };
const inFlight = new Map<string, Promise<string>>();
const resolvedCache = new Map<string, CachedImageEntry>();
let resolvedCacheBytes = 0;

function canUseBlobUrl(): boolean {
    return (
        typeof window !== 'undefined'
        && typeof document !== 'undefined'
        && typeof Blob !== 'undefined'
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function'
    );
}

function bytesToImageUri(bytes: Uint8Array, mime: string): { uri: string; isBlobUrl: boolean } {
    if (canUseBlobUrl()) {
        const blob = new Blob([bytes as BlobPart], { type: mime });
        return { uri: URL.createObjectURL(blob), isBlobUrl: true };
    }
    return { uri: `data:${mime};base64,${encodeBase64(bytes)}`, isBlobUrl: false };
}

function getCacheEntry(key: string): string | null {
    const entry = resolvedCache.get(key);
    if (!entry) return null;
    // Touch LRU order
    resolvedCache.delete(key);
    resolvedCache.set(key, entry);
    return entry.uri;
}

function setCacheEntry(key: string, entry: CachedImageEntry): void {
    const existing = resolvedCache.get(key);
    if (existing) {
        resolvedCacheBytes -= existing.bytes;
        resolvedCache.delete(key);
        if (existing.isBlobUrl && existing.uri !== entry.uri && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(existing.uri);
        }
    }
    if (entry.bytes > MAX_CACHE_BYTES) {
        return;
    }
    resolvedCache.set(key, entry);
    resolvedCacheBytes += entry.bytes;
    while (resolvedCache.size > MAX_CACHE_ENTRIES || resolvedCacheBytes > MAX_CACHE_BYTES) {
        const oldestKey = resolvedCache.keys().next().value;
        if (oldestKey === undefined || oldestKey === key) break;
        const oldest = resolvedCache.get(oldestKey)!;
        resolvedCache.delete(oldestKey);
        resolvedCacheBytes -= oldest.bytes;
        if (oldest.isBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(oldest.uri);
        }
    }
}

export function clearMarkdownImageCache(): void {
    for (const entry of resolvedCache.values()) {
        if (entry.isBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(entry.uri);
        }
    }
    resolvedCache.clear();
    resolvedCacheBytes = 0;
}

export function getCachedMarkdownImage(sessionId: string, path: string, mime: string): string | null {
    return getCacheEntry(JSON.stringify([sessionId, path, mime]));
}

export function getCachedSavedFileImage(id: string): string | null {
    return getCacheEntry(JSON.stringify(['saved-file', id]));
}

async function readImage(sessionId: string, path: string, mime: string): Promise<CachedImageEntry> {
    let offset = 0;
    let size: number | undefined;
    let revision: string | undefined;
    const chunks: Uint8Array[] = [];
    do {
        const part = await readSessionResource<ImageChunk>(
            sessionId, { path, action: 'download', ...(offset ? { offset, revision } : {}) },
        );
        if (!part.success || !part.content || !Number.isSafeInteger(part.size) || part.size! <= 0 || part.size! > MAX_IMAGE_BYTES) throw new Error('Image unavailable');
        if (size === undefined) { size = part.size; revision = part.revision; }
        if (part.size !== size || part.revision !== revision) throw new Error('Image changed during reading');
        const bytes = decodeBase64(part.content);
        if (!bytes.length || offset + bytes.length > size!) throw new Error('Invalid image chunk');
        chunks.push(bytes);
        offset += bytes.length;
        if (part.nextOffset == null) break;
        if (part.nextOffset !== offset || offset >= size!) throw new Error('Invalid image cursor');
    } while (offset < MAX_IMAGE_BYTES);
    if (size === undefined || offset !== size) throw new Error('Incomplete image');
    const bytes = new Uint8Array(size);
    let cursor = 0;
    for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.length; }
    const { uri, isBlobUrl } = bytesToImageUri(bytes, mime);
    return { uri, bytes: size, isBlobUrl };
}

async function readSavedImage(id: string): Promise<CachedImageEntry> {
    const { getFileAsset, readFileAssetParts } = await import('@/sync/apiFileAssets');
    const file = await getFileAsset(id);
    const mime = resolveFileImageMime(file.manifest.name, file.manifest.mimeType);
    if (!mime) throw new UnsupportedSavedImageError();
    const size = file.manifest.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_IMAGE_BYTES) throw new Error('Image unavailable');
    const bytes = new Uint8Array(size);
    let cursor = 0;
    await readFileAssetParts(file, async chunk => {
        if (!chunk.length || cursor + chunk.length > size) throw new Error('Invalid image chunk');
        bytes.set(chunk, cursor);
        cursor += chunk.length;
    });
    if (cursor !== size) throw new Error('Incomplete image');
    const { uri, isBlobUrl } = bytesToImageUri(bytes, mime);
    return { uri, bytes: size, isBlobUrl };
}

/** Coalesce simultaneous views and retain a bounded LRU cache so scrolling or switching chats renders instantly. */
export function loadMarkdownImage(sessionId: string, path: string, mime: string, options?: { forceRefresh?: boolean }): Promise<string> {
    const key = JSON.stringify([sessionId, path, mime]);
    if (!options?.forceRefresh) {
        const cached = getCacheEntry(key);
        if (cached) return Promise.resolve(cached);
    }
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = readImage(sessionId, path, mime)
        .then((entry) => {
            setCacheEntry(key, entry);
            return entry.uri;
        })
        .finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}

/** Decrypt and assemble a published LMC FileAsset image for inline Markdown rendering, with bounded LRU caching. */
export function loadSavedFileImage(id: string, options?: { forceRefresh?: boolean }): Promise<string> {
    const key = JSON.stringify(['saved-file', id]);
    if (!options?.forceRefresh) {
        const cached = getCacheEntry(key);
        if (cached) return Promise.resolve(cached);
    }
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = readSavedImage(id)
        .then((entry) => {
            setCacheEntry(key, entry);
            return entry.uri;
        })
        .finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}
