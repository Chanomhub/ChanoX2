import { sdk } from '@/libs/sdk';

const SPLIT_PART_RE = /\.(?:7z|zip|rar)\.\d{3}$/i;

export function isSplitArchiveUrl(url: string): boolean {
    return SPLIT_PART_RE.test(url.split(/[?#]/)[0] ?? '');
}

/**
 * Resolve every part of a split archive from the public download file API.
 * Falls back to the clicked URL alone when the API is unavailable.
 */
export async function resolveArchivePartUrls(url: string, downloadId?: number): Promise<string[]> {
    if (!isSplitArchiveUrl(url) || !downloadId) return [url];
    try {
        const base = sdk.config.apiUrl || 'https://api.chanomhub.com';
        const res = await fetch(`${base}/api/downloads/file/${downloadId}`);
        if (!res.ok) return [url];
        const body = await res.json();
        const parts: Array<{ fullUrl?: string }> = body?.data?.parts ?? body?.parts ?? [];
        const urls = parts
            .map((p) => p.fullUrl)
            .filter((u): u is string => typeof u === 'string' && u.length > 0);
        return urls.length > 1 ? urls : [url];
    } catch {
        return [url];
    }
}
