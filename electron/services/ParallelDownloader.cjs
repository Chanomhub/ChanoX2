const { net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Parallel Downloader Service for ChanoX2
 * Optimized for storage.chanomhub.com
 */
class ParallelDownloader {
    constructor(win, downloadDirectory, activeDownloads, getNextId) {
        this.win = win;
        this.downloadDirectory = downloadDirectory;
        this.activeDownloads = activeDownloads;
        this.getNextId = getNextId;
    }

    /**
     * Start a parallel download
     * @param {string} url - Download URL
     * @param {Object} headers - Optional headers (e.g. Auth)
     * @param {Object} metadata - Optional metadata (e.g. filename)
     */
    async download(url, headers = {}, metadata = {}) {
        const id = this.getNextId();
        const controller = new AbortController();
        const { signal } = controller;

        const downloadInfo = {
            id,
            url,
            headers,
            controller,
            status: 'downloading',
            receivedBytes: 0,
            totalBytes: 0,
            startTime: Date.now(),
            lastReportTime: Date.now(),
            lastReceivedBytes: 0,
            cancel: () => controller.abort(),
            isPaused: () => false // Custom downloader doesn't support pause yet
        };

        this.activeDownloads.set(id, downloadInfo);

        try {
            console.log(`[ParallelDownloader] Starting download for: ${url}`);

            // 1. Get file info (HEAD request)
            // A 40x on HEAD (e.g. 405 from servers without HEAD support) resolves,
            // not rejects — so both cases must fall back to a 1-byte ranged GET.
            let headRes = await fetch(url, {
                method: 'HEAD',
                headers: { ...headers },
                signal
            }).catch(() => null);

            if (!headRes || (!headRes.ok && headRes.status !== 206)) {
                headRes = await fetch(url, {
                    method: 'GET',
                    headers: { ...headers, 'Range': 'bytes=0-0' },
                    signal
                });
            }

            if (!headRes.ok && headRes.status !== 206) {
                throw new Error(`Failed to fetch file info: HTTP ${headRes.status}`);
            }

            // Get total size from Content-Length or Content-Range
            let totalBytes = parseInt(headRes.headers.get('Content-Length') || '0', 10);
            const contentRange = headRes.headers.get('Content-Range');
            if (contentRange) {
                const match = contentRange.match(/\/(\d+)$/);
                if (match) totalBytes = parseInt(match[1], 10);
            }

            const acceptRanges = headRes.headers.get('Accept-Ranges') === 'bytes' || !!contentRange;
            const contentDisposition = headRes.headers.get('Content-Disposition');
            const filename = metadata.filename || this.getFilenameFromUrl(url, contentDisposition);

            const savePath = path.join(this.downloadDirectory, filename);

            downloadInfo.totalBytes = totalBytes;
            downloadInfo.filename = filename;
            downloadInfo.savePath = savePath;

            // Notify started
            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-started', { id, filename, totalBytes });
            }

            // If file is small (< 10MB) or no range support, do single stream
            const CHUNK_SIZE = 10 * 1024 * 1024; // 10MB
            if (totalBytes <= CHUNK_SIZE || !acceptRanges) {
                console.log(`[ParallelDownloader] Range not supported or file too small, using single stream`);
                await this.downloadSingle(downloadInfo, signal);
            } else {
                console.log(`[ParallelDownloader] Using parallel download with chunks`);
                await this.downloadParallel(downloadInfo, CHUNK_SIZE, signal);
            }

            // Notify complete
            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-complete', { id, path: savePath, filename });
            }
            this.activeDownloads.delete(id);

        } catch (error) {
            if (signal.aborted) {
                console.log(`[ParallelDownloader] Download cancelled: ${id}`);
                if (this.win && !this.win.isDestroyed()) {
                    this.win.webContents.send('download-error', { id, error: 'Download cancelled' });
                }
            } else {
                console.error(`[ParallelDownloader] Download failed: ${error.message}`);
                if (this.win && !this.win.isDestroyed()) {
                    this.win.webContents.send('download-error', { id, error: error.message });
                }
            }
            this.activeDownloads.delete(id);
        }
    }

    /**
     * Download a split archive (.7z.001/.002/...) as one job: parts land in
     * the downloads folder, are merged into the single archive file, and the
     * part files are removed. Progress reports against the summed size.
     */
    async downloadParts(urls, headers = {}) {
        if (!Array.isArray(urls) || urls.length === 0) return;

        const id = this.getNextId();
        const controller = new AbortController();
        const { signal } = controller;

        const downloadInfo = {
            id,
            url: urls[0],
            headers,
            controller,
            status: 'downloading',
            receivedBytes: 0,
            totalBytes: 0,
            startTime: Date.now(),
            lastReportTime: Date.now(),
            lastReceivedBytes: 0,
            cancel: () => controller.abort(),
            isPaused: () => false
        };
        this.activeDownloads.set(id, downloadInfo);

        const partPaths = [];
        try {
            const archiveName = this.getFilenameFromUrl(urls[0]).replace(/\.\d{3}$/i, '');
            const archivePath = path.join(this.downloadDirectory, archiveName);
            downloadInfo.filename = archiveName;
            downloadInfo.savePath = archivePath;

            if (!fs.existsSync(this.downloadDirectory)) {
                fs.mkdirSync(this.downloadDirectory, { recursive: true });
            }

            let totalBytes = 0;
            for (const url of urls) {
                totalBytes += await this.getContentLength(url, headers, signal);
            }
            downloadInfo.totalBytes = totalBytes;

            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-started', { id, filename: archiveName, totalBytes });
            }

            for (const url of urls) {
                if (signal.aborted) break;
                const partPath = path.join(this.downloadDirectory, this.getFilenameFromUrl(url));
                await this.downloadPartStream(url, headers, partPath, downloadInfo, signal);
                partPaths.push(partPath);
            }
            if (signal.aborted) throw new Error('Download cancelled');

            await this.mergeFiles(partPaths, archivePath);
            for (const partPath of partPaths) {
                try { fs.unlinkSync(partPath); } catch (e) { /* best effort */ }
            }

            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-complete', {
                    id,
                    path: archivePath,
                    filename: archiveName
                });
            }
            this.activeDownloads.delete(id);
        } catch (error) {
            for (const partPath of partPaths) {
                try { fs.unlinkSync(partPath); } catch (e) { /* best effort */ }
            }
            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-error', {
                    id,
                    error: signal.aborted ? 'Download cancelled' : error.message
                });
            }
            this.activeDownloads.delete(id);
        }
    }

    /** Content-Length of a URL (0 when unknown). */
    async getContentLength(url, headers, signal) {
        const res = await fetch(url, { method: 'HEAD', headers: { ...headers }, signal }).catch(() => null);
        if (res && res.ok) {
            const len = parseInt(res.headers.get('Content-Length') || '0', 10);
            if (len > 0) return len;
        }
        return 0;
    }

    /** Stream one archive part to disk while feeding the shared progress info. */
    async downloadPartStream(url, headers, savePath, info, signal) {
        const res = await fetch(url, { headers, signal });
        if (!res.ok) throw new Error(`Part download failed: HTTP ${res.status}`);
        if (!res.body) throw new Error('Response body is empty');

        const fileStream = fs.createWriteStream(savePath);
        const reader = res.body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (signal.aborted) {
                    await reader.cancel();
                    break;
                }
                if (!fileStream.write(Buffer.from(value))) {
                    await new Promise((resolve) => fileStream.once('drain', resolve));
                }
                info.receivedBytes += value.length;
                this.reportProgress(info);
            }
        } finally {
            fileStream.end();
            await new Promise((resolve) => fileStream.on('finish', resolve));
        }
    }

    /** Concatenate the parts (in order) into the archive file. */
    async mergeFiles(partPaths, archivePath) {
        await new Promise((resolve, reject) => {
            const out = fs.createWriteStream(archivePath);
            out.on('error', reject);
            out.on('finish', resolve);

            const appendNext = (index) => {
                if (index >= partPaths.length) {
                    out.end();
                    return;
                }
                const rs = fs.createReadStream(partPaths[index]);
                rs.on('error', reject);
                rs.on('end', () => appendNext(index + 1));
                rs.pipe(out, { end: false });
            };
            appendNext(0);
        });
    }

    /**
     * Parallel download implementation
     */
    async downloadParallel(info, chunkSize, signal) {
        const { url, headers, totalBytes, savePath } = info;
        const totalChunks = Math.ceil(totalBytes / chunkSize);
        const concurrency = 4;

        // Ensure directory exists
        const dir = path.dirname(savePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        const fd = fs.openSync(savePath, 'w');

        try {
            const chunks = Array.from({ length: totalChunks }, (_, i) => i);
            let activeWorkers = 0;
            let errorOccurred = null;

            const downloadChunk = async (index) => {
                if (signal.aborted || errorOccurred) return;

                const start = index * chunkSize;
                const end = Math.min(start + chunkSize - 1, totalBytes - 1);

                try {
                    const res = await fetch(url, {
                        headers: { ...headers, 'Range': `bytes=${start}-${end}` },
                        signal
                    });

                    if (!res.ok && res.status !== 206) {
                        throw new Error(`Chunk ${index} failed: HTTP ${res.status}`);
                    }

                    if (!res.body) throw new Error(`Chunk ${index} body is empty`);
                    const reader = res.body.getReader();
                    const chunks = [];
                    let chunkReceivedBytes = 0;

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        if (signal.aborted) {
                            await reader.cancel();
                            return;
                        }

                        chunks.push(value);
                        chunkReceivedBytes += value.length;
                        info.receivedBytes += value.length;
                        this.reportProgress(info);
                    }

                    const buffer = Buffer.concat(chunks.map(c => Buffer.from(c)));
                    fs.writeSync(fd, buffer, 0, buffer.length, start);
                } catch (err) {
                    errorOccurred = err;
                    throw err;
                }
            };

            // Process chunks with concurrency
            const worker = async () => {
                while (chunks.length > 0 && !signal.aborted && !errorOccurred) {
                    const index = chunks.shift();
                    await downloadChunk(index);
                }
            };

            const workers = Array(Math.min(concurrency, totalChunks)).fill(null).map(() => worker());
            await Promise.all(workers);

            if (errorOccurred) throw errorOccurred;

        } finally {
            fs.closeSync(fd);
        }
    }

    /**
     * Single stream fallback
     */
    async downloadSingle(info, signal) {
        const { url, headers, savePath } = info;

        // Ensure directory exists
        const dir = path.dirname(savePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        const res = await fetch(url, { headers, signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const fileStream = fs.createWriteStream(savePath);

        if (!res.body) throw new Error('Response body is empty');
        const reader = res.body.getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (signal.aborted) {
                    await reader.cancel();
                    break;
                }

                fileStream.write(Buffer.from(value));
                info.receivedBytes += value.length;
                this.reportProgress(info);
            }
        } finally {
            fileStream.end();
            // Wait for file stream to finish
            await new Promise((resolve) => fileStream.on('finish', resolve));
        }
    }

    /**
     * Report progress to renderer
     */
    reportProgress(info) {
        const now = Date.now();
        const timeDiff = (now - info.lastReportTime) / 1000;

        // Report every 500ms or so to avoid flooding IPC
        if (timeDiff >= 0.5 || info.receivedBytes === info.totalBytes) {
            const bytesDiff = info.receivedBytes - info.lastReceivedBytes;
            const speed = timeDiff > 0 ? bytesDiff / timeDiff : 0;

            if (this.win && !this.win.isDestroyed()) {
                this.win.webContents.send('download-progress', {
                    id: info.id,
                    receivedBytes: info.receivedBytes,
                    totalBytes: info.totalBytes,
                    speed: Math.round(speed)
                });
            }

            info.lastReportTime = now;
            info.lastReceivedBytes = info.receivedBytes;
        }
    }

    /**
     * Extract filename from URL or Content-Disposition
     */
    getFilenameFromUrl(url, contentDisposition) {
        if (contentDisposition) {
            // RFC 5987 (filename*=UTF-8''...) must be matched before the generic
            // filename= pattern, whose [^"';] class stops at the '' delimiter
            const utf8 = contentDisposition.match(/filename\*=(?:utf-8|UTF-8)''([^;]+)/i);
            if (utf8) {
                try {
                    return decodeURIComponent(utf8[1]);
                } catch (e) { /* malformed escape — fall through to plain name */ }
            }
            const match = contentDisposition.match(/filename=["']?([^"';]+)["']?/);
            if (match) {
                return match[1];
            }
        }

        try {
            const urlObj = new URL(url);
            const pathname = urlObj.pathname;
            const filename = path.basename(pathname);
            if (filename && filename !== '/') return filename;
        } catch (e) { }

        return 'download-' + crypto.randomBytes(4).toString('hex');
    }
}

module.exports = ParallelDownloader;
