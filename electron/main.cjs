const { app, BrowserWindow, ipcMain, dialog, session, shell, net, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

// Load .env manually
const envPath = path.join(__dirname, '../.env');
if (fs.existsSync(envPath)) {
    console.log('[Main] Loading .env file...');
    try {
        const envContent = fs.readFileSync(envPath, 'utf-8');
        envContent.split(/\r?\n/).forEach(line => {
            const [key, ...valueParts] = line.split('=');
            if (key && valueParts.length > 0) {
                const k = key.trim();
                const v = valueParts.join('=').trim();
                if (k && !k.startsWith('#')) {
                    process.env[k] = v;
                }
            }
        });
    } catch (err) {
        console.error('[Main] Error loading .env:', err);
    }
}

const platformHandler = require('./platforms/index.cjs');
const GameCompatibility = require('./services/GameCompatibility.cjs');
const ExtractorService = require('./services/ExtractorService.cjs');
const ParallelDownloader = require('./services/ParallelDownloader.cjs');
const DiscordService = require('./services/DiscordService.cjs');
const PatcherService = require('./services/PatcherService.cjs');
const { autostartFile, desktopEntry } = require('./lib/autostart.cjs');

// Set app name to ensure userData path is correct
app.name = 'ChanoX2';

// Register as default protocol client for chanox2://
if (process.defaultApp) {
    if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('chanox2', process.execPath, [path.resolve(process.argv[1])]);
    }
} else {
    app.setAsDefaultProtocolClient('chanox2');
}

// Error handling
process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
});

// Constants
const HOME_DIR = app.getPath('home');
const DEFAULT_DIR = path.join(HOME_DIR, 'ChanoX2Library');
const USER_DATA_DIR = app.getPath('userData');

// Optimization: Disable site isolation to reduce memory usage
// This allows the renderer process to be shared/consolidated where possible.
app.commandLine.appendSwitch('disable-site-isolation-trials');

// File paths
const GAME_CONFIG_FILE = path.join(USER_DATA_DIR, 'games-config.json');
const SETTINGS_FILE = path.join(USER_DATA_DIR, 'settings.json');
const DOWNLOADS_FILE = path.join(USER_DATA_DIR, 'downloads.json');
const LIBRARY_FILE = path.join(USER_DATA_DIR, 'library.json');
const AUTH_FILE = path.join(USER_DATA_DIR, 'auth.json');
const ARCHIVES_DIR = path.join(DEFAULT_DIR, 'archives');

// State
let mainWindow = null;
const activeDownloads = new Map();
const runningGames = new Map(); // Track running game processes: gameId -> { subprocess, startTime }
let downloadId = Date.now();
let downloadDirectory = DEFAULT_DIR;
let oauthServer = null;
const OAUTH_CALLBACK_PORT = 9876;
let parallelDownloader = null;

const { parseLaunchGameArg, parseProtocolUrl, loadJsonFile, saveJsonFile, parseIni, serializeIni } = require('./lib/parsers.cjs');
const { withDefaults, mergeSettings, SETTINGS_DEFAULTS } = require('./lib/settings.cjs');

let pendingGameLaunch = parseLaunchGameArg(process.argv.slice(1));
let pendingDeepLink = parseProtocolUrl(process.argv.slice(1));

// macOS: Handle deep links when app is already running
app.on('open-url', (event, url) => {
    event.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('deep-link', { url });
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
    } else {
        pendingDeepLink = url;
    }
});

// Shortcut paths
// Shortcut paths
function getShortcutPath(gameId, title) {
    return platformHandler.getShortcutPath(app, title);
}

// Get app icon path
function getAppIconPath() {
    // In development
    const devIcon = path.join(__dirname, '../public/icon.png');
    if (fs.existsSync(devIcon)) return devIcon;

    // In production (resources folder)
    const prodIcon = path.join(process.resourcesPath, 'icon.png');
    if (fs.existsSync(prodIcon)) return prodIcon;

    // Fallback to installed icon location on Linux
    const linuxIcon = '/usr/share/icons/hicolor/256x256/apps/chanox2.png';
    if (fs.existsSync(linuxIcon)) return linuxIcon;

    return 'application-x-executable'; // System fallback
}

// Download and cache icon for game shortcuts
async function downloadGameIcon(gameId, coverImageUrl) {
    if (!coverImageUrl || !coverImageUrl.startsWith('http')) {
        return null;
    }

    try {
        const iconsDir = path.join(USER_DATA_DIR, 'game-icons');
        if (!fs.existsSync(iconsDir)) {
            fs.mkdirSync(iconsDir, { recursive: true });
        }

        const iconPath = path.join(iconsDir, `${gameId}.png`);

        // Skip if already cached
        if (fs.existsSync(iconPath)) {
            return iconPath;
        }

        // Download the image
        const response = await fetch(coverImageUrl);
        if (!response.ok) throw new Error('Failed to download icon');

        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(iconPath, buffer);

        console.log('Downloaded game icon:', iconPath);
        return iconPath;
    } catch (err) {
        console.error('Failed to download icon:', err.message);
        return null;
    }
}

// Download and cache cover image for library (offline support)
async function downloadCoverImage(gameId, coverImageUrl) {
    if (!coverImageUrl || !coverImageUrl.startsWith('http')) {
        return null;
    }

    try {
        const coversDir = path.join(USER_DATA_DIR, 'game-covers');
        if (!fs.existsSync(coversDir)) {
            fs.mkdirSync(coversDir, { recursive: true });
        }

        // Get file extension from URL or default to jpg
        const urlPath = new URL(coverImageUrl).pathname;
        const ext = path.extname(urlPath) || '.jpg';
        const coverPath = path.join(coversDir, `${gameId}${ext}`);

        // Skip if already cached
        if (fs.existsSync(coverPath)) {
            console.log('Cover already cached:', coverPath);
            return coverPath;
        }

        // Download the image
        const response = await fetch(coverImageUrl);
        if (!response.ok) throw new Error('Failed to download cover');

        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(coverPath, buffer);

        console.log('Downloaded cover image:', coverPath);
        return coverPath;
    } catch (err) {
        console.error('Failed to download cover:', err.message);
        return null;
    }
}

// Extraction is now handled by ExtractorService using native OS tools

// Ensure default directory exists
try {
    if (!fs.existsSync(DEFAULT_DIR)) {
        fs.mkdirSync(DEFAULT_DIR, { recursive: true });
    }
    // Create archives subfolder
    if (!fs.existsSync(ARCHIVES_DIR)) {
        fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
    }
} catch (err) {
    console.error('Failed to create default library directory:', err);
}

// ============= Helper Functions =============

function compareVersions(v1, v2) {
    const p1 = v1.split('.').map(Number);
    const p2 = v2.split('.').map(Number);
    for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
        const n1 = p1[i] || 0;
        const n2 = p2[i] || 0;
        if (n1 > n2) return 1;
        if (n1 < n2) return -1;
    }
    return 0;
}

// ============= Window Creation =============

function createWindow() {
    // Fix Cloudflare Hotlink Protection (Error 1011)
    // Some resources on cdn.chanomhub.com have hotlink protection enabled.
    // We spoof the Referer and Origin to make it look like it's coming from the main site.
    session.defaultSession.webRequest.onBeforeSendHeaders(
        { urls: ['*://*.chanomhub.com/*'] },
        (details, callback) => {
            details.requestHeaders['Referer'] = 'https://chanomhub.com/';
            details.requestHeaders['Origin'] = 'https://chanomhub.com';
            callback({ requestHeaders: details.requestHeaders });
        }
    );

    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 1024,
        minHeight: 600,
        icon: path.join(__dirname, '../public/icon.png'),
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            webSecurity: false,
            preload: path.join(__dirname, 'preload.cjs'),
        },
        frame: false, // Frameless for custom title bar
        backgroundColor: '#1e2329',
    });

    const isDev = process.env.NODE_ENV === 'development';

    if (isDev) {
        // Development: Load from Vite dev server
        console.log('Loading from Vite dev server (localhost:5173)...');
        mainWindow.webContents.session.clearCache().then(() => {
            mainWindow.loadURL('http://localhost:5173');
        });
        mainWindow.webContents.openDevTools();
    } else {
        // Production: Load from built files
        console.log('Loading from built files...');
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }

    // F12 to toggle DevTools
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.key === 'F12' && input.type === 'keyDown') {
            mainWindow.webContents.toggleDevTools();
        }
    });

    // Handle external links
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('http') && !url.includes('localhost')) {
            shell.openExternal(url);
            return { action: 'deny' };
        }
        return { action: 'allow' };
    });

    // Download handling
    mainWindow.webContents.session.on('will-download', (event, item) => {
        const id = downloadId++;
        const filename = item.getFilename();
        const savePath = path.join(downloadDirectory, filename);
        item.setSavePath(savePath);

        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-started', {
                id,
                filename,
                totalBytes: item.getTotalBytes()
            });
        }

        activeDownloads.set(id, item);

        let lastReceivedBytes = 0;
        let lastTime = Date.now();

        item.on('updated', (event, state) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                if (state === 'progressing') {
                    const currentTime = Date.now();
                    const currentBytes = item.getReceivedBytes();
                    const timeDiff = (currentTime - lastTime) / 1000;
                    const bytesDiff = currentBytes - lastReceivedBytes;
                    const speed = timeDiff > 0 ? bytesDiff / timeDiff : 0;

                    mainWindow.webContents.send('download-progress', {
                        id,
                        receivedBytes: currentBytes,
                        totalBytes: item.getTotalBytes(),
                        speed: Math.round(speed)
                    });

                    lastReceivedBytes = currentBytes;
                    lastTime = currentTime;
                }
            }
        });

        item.once('done', (event, state) => {
            activeDownloads.delete(id);
            if (mainWindow && !mainWindow.isDestroyed()) {
                if (state === 'completed') {
                    mainWindow.webContents.send('download-complete', {
                        id,
                        path: item.getSavePath(),
                        filename
                    });
                } else {
                    mainWindow.webContents.send('download-error', {
                        id,
                        error: state === 'cancelled' ? 'Download cancelled' : 'Download failed'
                    });
                }
            }
        });
    });

    mainWindow.on('close', (event) => {
        if (isQuitting || !settingsNow().closeToTray) return;
        event.preventDefault();
        mainWindow.hide();
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    // Initialize parallel downloader
    parallelDownloader = new ParallelDownloader(mainWindow, downloadDirectory, activeDownloads, () => downloadId++);
}

// ============= IPC Handlers =============

// --- File Extraction (using native OS tools) ---
ipcMain.handle('extract-file', async (event, { filePath, destPath }) => {
    return await ExtractorService.extractFile(filePath, destPath);
});

// --- Check Extraction Tools ---
ipcMain.handle('check-extraction-tools', async () => {
    return ExtractorService.checkExtractionTools();
});

// --- Directory Operations ---
ipcMain.handle('select-download-directory', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
    });
    return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('select-game-folder', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
    });

    if (result.canceled || result.filePaths.length === 0) return null;

    const selectedPath = result.filePaths[0];

    // 1. System Folder Protection - OS Specific
    const systemDirs = platformHandler.getBlockedSystemDirectories(app);

    // Normalize paths for comparison (remove trailing slashes)
    const normalizedSelected = path.normalize(selectedPath);
    const isSystemDir = systemDirs.some(dir => {
        const normalizedSystem = path.normalize(dir);
        return normalizedSelected === normalizedSystem;
    });

    if (isSystemDir) {
        dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: 'Invalid Folder',
            message: 'You cannot select a system or root user directory as a game.',
            detail: 'Please select a specific folder inside containing the game files.'
        });
        return null;
    }

    // 2. Scan for executables validation
    const executables = scanDir(selectedPath, 0, 2); // Scan up to depth 2 is usually enough for a quick check
    const hasGameExecutable = executables.length > 0;

    if (!hasGameExecutable) {
        const userChoice = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            title: 'No Game Found',
            message: 'No game executables found in this folder.',
            detail: 'This folder does not appear to contain any recognized game launchers (.exe, .x86_64, etc). Are you sure you want to add this folder?',
            buttons: ['Cancel', 'Add Anyway'],
            defaultId: 0,
            cancelId: 0
        });

        if (userChoice.response === 0) {
            return null;
        }
    }

    return selectedPath;
});

ipcMain.handle('select-game-archive', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: [
            { name: 'Archives', extensions: ['zip', '7z', 'rar', 'tar', 'gz', 'iso'] }
        ]
    });
    return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('get-disk-space', async (event, checkPath) => {
    try {
        const stats = await fs.promises.statfs(checkPath);
        return {
            free: stats.bfree * stats.bsize,
            total: stats.blocks * stats.bsize,
            available: stats.bavail * stats.bsize
        };
    } catch (error) {
        console.error('Failed to check disk space:', error);
        return null;
    }
});

async function calculateDirSize(dirPath) {
    let size = 0;
    try {
        const files = await fs.promises.readdir(dirPath, { withFileTypes: true });
        const promises = files.map(async (file) => {
            const filePath = path.join(dirPath, file.name);
            if (file.isDirectory()) {
                size += await calculateDirSize(filePath);
            } else if (file.isFile()) {
                const stat = await fs.promises.stat(filePath);
                size += stat.size;
            }
        });
        await Promise.all(promises);
    } catch (e) {
        // Ignore file errors or missing paths silently to avoid crashing
    }
    return size;
}

ipcMain.handle('get-directory-size', async (event, dirPath) => {
    if (!dirPath || !fs.existsSync(dirPath)) return 0;
    try {
        const stats = await fs.promises.stat(dirPath);
        if (!stats.isDirectory()) return stats.size;
        return await calculateDirSize(dirPath);
    } catch (error) {
        console.error('Failed to get directory size:', error);
        return 0;
    }
});

ipcMain.handle('get-file-size', async (event, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return 0;
    try {
        const stats = await fs.promises.stat(filePath);
        return stats.size;
    } catch (error) {
        console.error('Failed to get file size:', error);
        return 0;
    }
});

ipcMain.handle('set-download-directory', (event, dirPath) => {
    if (dirPath && fs.existsSync(dirPath)) {
        downloadDirectory = dirPath;
        return true;
    }
    return false;
});

ipcMain.handle('get-download-directory', () => downloadDirectory);

// --- Download Control ---
ipcMain.on('cancel-download', (event, id) => {
    const item = activeDownloads.get(id);
    if (item && !item.isPaused()) {
        item.cancel();
        activeDownloads.delete(id);
    }
});

ipcMain.on('download-parts', (event, { urls, headers }) => {
    console.log('[Main] Received download-parts request:', urls?.length, 'parts');
    if (!parallelDownloader || !Array.isArray(urls) || urls.length === 0) return;
    parallelDownloader.downloadDirectory = downloadDirectory;
    parallelDownloader.downloadParts(urls, headers || {});
});

ipcMain.on('download-file', (event, { url, headers }) => {
    console.log('[Main] Received download-file request:', url);
    console.log('   Headers:', headers ? 'Present' : 'None');

    // Use parallel downloader for storage.chanomhub.com
    if (url.includes('storage.chanomhub.com')) {
        if (parallelDownloader) {
            // Update directory in case it changed
            parallelDownloader.downloadDirectory = downloadDirectory;
            parallelDownloader.download(url, headers);
            return;
        }
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
        const options = {};
        if (headers) {
            options.headers = headers;
        }
        win.webContents.downloadURL(url, options);
    } else {
        console.error('[Main] Could not find sender window for download');
    }
});

// --- File System ---
ipcMain.handle('read-directory', async (event, dirPath) => {
    try {
        if (!dirPath || !fs.existsSync(dirPath)) {
            return { success: false, entries: [], error: 'Directory not found' };
        }
        // If the path is a file, use its parent directory
        const stat = fs.statSync(dirPath);
        if (!stat.isDirectory()) {
            dirPath = path.dirname(dirPath);
        }
        const entries = fs.readdirSync(dirPath).filter(name => !name.startsWith('PaxHeader')).map(name => {
            const fullPath = path.join(dirPath, name);
            try {
                const stat = fs.statSync(fullPath);
                return {
                    name,
                    path: fullPath,
                    isDirectory: stat.isDirectory(),
                    size: stat.isDirectory() ? 0 : stat.size,
                };
            } catch {
                return { name, path: fullPath, isDirectory: false, size: 0 };
            }
        });
        // Sort: directories first, then files, alphabetically
        entries.sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
        return { success: true, entries };
    } catch (err) {
        return { success: false, entries: [], error: err.message };
    }
});

ipcMain.on('show-item-in-folder', (event, fullPath) => shell.showItemInFolder(fullPath));
ipcMain.on('open-path', async (event, fullPath) => await shell.openPath(fullPath));
ipcMain.on('open-external', (event, url) => shell.openExternal(url));

ipcMain.on('open-new-window', (event, url) => {
    const parent = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const win = new BrowserWindow({
        width: 1024,
        height: 768,
        parent: parent,
        modal: false,
        backgroundColor: '#1b2838',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true // Safer for external content
        },
        autoHideMenuBar: true
    });

    // Add custom menu or remove it
    win.removeMenu();

    win.loadURL(url);

    // Handlers for the new window events
    win.webContents.setWindowOpenHandler(({ url }) => {
        // If the new window tries to open another window, open it in default browser
        shell.openExternal(url);
        return { action: 'deny' };
    });

    // NOTE: Downloads from child windows are automatically handled by mainWindow's session
    // handler since they share the same default session. No need for duplicate handler here.
});

// --- Mod Management ---
ipcMain.handle('install-mod', async (event, { url, installPath, filename, headers }) => {
    console.log(`[Main] Mod Install Request: ${url}`);
    if (headers && headers.Authorization) {
        console.log(`   Auth: Bearer ${headers.Authorization.substring(7, 15)}...`);
    }

    return new Promise((resolve, reject) => {
        const filePath = path.join(installPath, filename);
        console.log(`   Path: ${filePath}`);

        try {
            // Ensure directory exists
            if (!fs.existsSync(installPath)) {
                fs.mkdirSync(installPath, { recursive: true });
            }

            const file = fs.createWriteStream(filePath);
            const request = net.request({
                url,
                method: 'GET',
                redirect: 'follow'
            });

            // Set headers explicitly
            if (headers) {
                for (const [key, value] of Object.entries(headers)) {
                    request.setHeader(key, value);
                }
            }

            request.on('response', (response) => {
                console.log(`   Response: ${response.statusCode} ${response.statusMessage}`);

                if (response.statusCode !== 200) {
                    file.close();
                    fs.unlink(filePath, () => { }); // Delete partial file
                    reject(new Error(`Download failed with status code: ${response.statusCode}`));
                    return;
                }

                // Simplified stream piping
                response.pipe(file);

                response.on('error', (err) => {
                    console.error('   Response Error:', err);
                    file.close();
                    fs.unlink(filePath, () => { });
                    reject(err);
                });
            });

            request.on('error', (err) => {
                console.error('   Request Error:', err);
                if (!file.destroyed) file.close();
                fs.unlink(filePath, () => { });
                reject(err);
            });

            file.on('finish', () => {
                file.close();
                console.log(`[Main] Mod installed successfully: ${filePath}`);
                resolve({ success: true, path: filePath });
            });

            file.on('error', (err) => {
                console.error('   File Error:', err);
                fs.unlink(filePath, () => { });
                reject(err);
            });

            request.end();
        } catch (err) {
            console.error('   Setup Error:', err);
            reject(err);
        }
    });
});

ipcMain.handle('read-file-content', async (event, filePath) => {
    try {
        if (fs.existsSync(filePath)) {
            const content = fs.readFileSync(filePath, 'utf-8');
            return content;
        }
        return null;
    } catch (err) {
        console.error(`[Main] Error reading file ${filePath}:`, err);
        throw err;
    }
});

ipcMain.handle('write-file-content', async (event, { filePath, content }) => {
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, content, 'utf-8');
        return true;
    } catch (err) {
        console.error(`[Main] Error writing file ${filePath}:`, err);
        return false;
    }
});

// --- LayerPack Integration ---
ipcMain.handle('check-lpack-conflicts', async (event, { filePath, destPath, key }) => {
    return { success: false, error: 'LayerPack integration is currently disabled' };
});

ipcMain.handle('get-lpack-metadata', async (event, { filePath, key }) => {
    return { success: false, error: 'LayerPack integration is currently disabled' };
});

ipcMain.handle('apply-patch', async (event, { gamePath, patchPath, modId }) => {
    try {
        const result = await PatcherService.applyPatch({
            gamePath,
            patchPath,
            modId,
            lingoPath: PatcherService.resolveLingoExecutable(),
        });
        return result;
    } catch (err) {
        console.error('[Main] Error applying patch:', err);
        return { success: false, error: err.message };
    }
});

ipcMain.handle('rollback-patch', async (event, { gamePath, backupId }) => {
    try {
        const result = await PatcherService.rollbackPatch({ gamePath, backupId });
        return result;
    } catch (err) {
        console.error('[Main] Error rolling back patch:', err);
        return { success: false, error: err.message };
    }
});

ipcMain.handle('extract-lpack', async (event, { filePath, destPath, key, modId, gamePath }) => {
    // If user passed a .patch.json or .patch.json.gz file to extract-lpack for compatibility
    if (filePath && (filePath.endsWith('.patch.json.gz') || filePath.endsWith('.patch.json'))) {
        return await PatcherService.applyPatch({
            gamePath: gamePath || destPath,
            patchPath: filePath,
            modId,
            lingoPath: PatcherService.resolveLingoExecutable(),
        });
    }
    return { success: false, error: 'LayerPack integration is deprecated in favor of .patch.json.gz' };
});

ipcMain.handle('rollback-lpack-extraction', async (event, { gamePath, backupId }) => {
    try {
        // Try PatcherService first
        return await PatcherService.rollbackPatch({ gamePath, backupId });
    } catch (patchErr) {
        // Fallback to legacy manifest if any
        try {
            const backupDir = path.join(gamePath, '.chanox2', 'backups', backupId);
            const manifestPath = path.join(backupDir, 'backup-manifest.json');

            if (!fs.existsSync(manifestPath)) {
                throw new Error('Backup manifest not found');
            }

            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
            const destPath = manifest.destPath ? path.join(gamePath, manifest.destPath) : gamePath;

            for (const file of manifest.extractedFiles || []) {
                const fullPath = path.join(destPath, file);
                if (fs.existsSync(fullPath) && !manifest.backedUpFiles?.includes(file)) {
                    fs.unlinkSync(fullPath);
                }
            }

            for (const file of manifest.backedUpFiles || []) {
                const sourcePath = path.join(backupDir, file);
                const targetPath = path.join(destPath, file);
                if (fs.existsSync(sourcePath)) {
                    fs.copyFileSync(sourcePath, targetPath);
                }
            }

            fs.renameSync(manifestPath, manifestPath + '.rolledback');
            return { success: true };
        } catch (err) {
            console.error(`[Main] Error rolling back:`, err);
            return { success: false, error: err.message };
        }
    }
});

ipcMain.handle('get-mod-backups', async (event, { gamePath, modId }) => {
    try {
        const backups = PatcherService.getModBackups({ gamePath, modId });
        return { success: true, backups };
    } catch (err) {
        console.error(`[Main] Error listing mod backups:`, err);
        return { success: false, error: err.message };
    }
});

ipcMain.handle('read-lpack-file', async (event, { filePath, key, innerPath }) => {
    return { success: false, error: 'LayerPack integration is deprecated' };
});

// --- Window Controls ---
ipcMain.on('window-minimize', () => mainWindow?.minimize());
ipcMain.on('window-maximize', () => {
    if (mainWindow) {
        mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    }
});
ipcMain.on('window-close', () => mainWindow?.close());

// --- OAuth Server ---
ipcMain.handle('start-oauth-server', (event, options) => {
    const apiBaseUrl = (options && options.apiBaseUrl) || process.env.VITE_API_URL || 'https://api.chanomhub.com';
    return new Promise((resolve, reject) => {
        if (oauthServer) {
            resolve({ port: OAUTH_CALLBACK_PORT });
            return;
        }

        oauthServer = http.createServer((req, res) => {
            const url = new URL(req.url, `http://localhost:${OAUTH_CALLBACK_PORT}`);

            if (url.pathname === '/callback') {
                res.writeHead(200, { 'Content-Type': 'text/html' });
                res.end(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>Login Successful</title>
            <style>
              body { font-family: system-ui; display: flex; justify-content: center; align-items: center; 
                     height: 100vh; margin: 0; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
              .container { text-align: center; color: white; padding: 40px; }
            </style>
          </head>
          <body>
            <div class="container">
              <h1 id="status">Login Successful!</h1>
              <p>You can close this tab and return to ChanoX2.</p>
            </div>
            <script>
              const apiBaseUrl = '${apiBaseUrl}';

              // First try Better Auth session exchange (new login)
              fetch(apiBaseUrl + '/api/auth/exchange', {
                method: 'POST',
                credentials: 'include'
              })
              .then(res => {
                if (!res.ok) throw new Error('Better Auth session exchange failed');
                return res.json();
              })
              .then(responseJson => {
                const loginData = responseJson.data || responseJson;
                const token = loginData.user?.token || loginData.token;
                const refreshToken = loginData.refreshToken;
                if (token) {
                  return fetch('/oauth-tokens', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ accessToken: token, refreshToken })
                  });
                }
                throw new Error('No token returned from Better Auth');
              })
              .then(() => setTimeout(() => window.close(), 1500))
              .catch(err => {
                console.warn('Better Auth exchange failed, trying legacy URL params fallback:', err);
                
                // Fallback to legacy URL parameters
                const hash = window.location.hash.substring(1);
                const params = new URLSearchParams(hash || window.location.search);
                const accessToken = params.get('access_token');
                const refreshToken = params.get('refresh_token');
                
                if (accessToken) {
                  fetch('/oauth-tokens', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ accessToken, refreshToken })
                  })
                  .then(() => setTimeout(() => window.close(), 1500))
                  .catch(localErr => {
                    console.error('Local callback post failed:', localErr);
                    document.getElementById('status').innerText = 'Authentication failed: ' + localErr.message;
                  });
                } else {
                  document.getElementById('status').innerText = 'Authentication failed: ' + err.message;
                }
              });
            </script>
          </body>
          </html>
        `);
            } else if (url.pathname === '/oauth-tokens' && req.method === 'POST') {
                let body = '';
                req.on('data', chunk => body += chunk);
                req.on('end', () => {
                    try {
                        const { accessToken, refreshToken } = JSON.parse(body);
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send('oauth-callback', { accessToken, refreshToken });
                            mainWindow.focus();
                        }
                        res.writeHead(200);
                        res.end('OK');
                        setTimeout(() => {
                            if (oauthServer) {
                                oauthServer.close();
                                oauthServer = null;
                            }
                        }, 2000);
                    } catch (e) {
                        res.writeHead(400);
                        res.end('Bad Request');
                    }
                });
            } else {
                res.writeHead(404);
                res.end('Not Found');
            }
        });

        oauthServer.listen(OAUTH_CALLBACK_PORT, () => resolve({ port: OAUTH_CALLBACK_PORT }));
        oauthServer.on('error', (err) => {
            oauthServer = null;
            reject(err);
        });
    });
});

ipcMain.handle('stop-oauth-server', () => {
    if (oauthServer) {
        oauthServer.close();
        oauthServer = null;
    }
    return true;
});

// --- Data Persistence ---
ipcMain.handle('get-game-config', (event, gameId) => loadJsonFile(GAME_CONFIG_FILE)[gameId] || null);
ipcMain.handle('save-game-config', (event, { gameId, config }) => {
    const fullConfig = loadJsonFile(GAME_CONFIG_FILE);
    fullConfig[gameId] = config;
    return saveJsonFile(GAME_CONFIG_FILE, fullConfig);
});

// Start at login: electron only supports Windows/macOS, Linux uses XDG autostart.
function applyStartAtLogin(enabled) {
    try {
        if (process.platform === 'linux') {
            const file = autostartFile(app.getPath('home'));
            if (!enabled) {
                if (fs.existsSync(file)) fs.unlinkSync(file);
                return { success: true };
            }
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, desktopEntry(process.execPath), 'utf-8');
            return { success: true, path: file };
        }
        app.setLoginItemSettings({ openAtLogin: enabled });
        return { success: true };
    } catch (error) {
        console.error('[Main] start-at-login failed:', error);
        return { success: false, error: String(error) };
    }
}

ipcMain.handle('get-global-settings', () => withDefaults(loadJsonFile(SETTINGS_FILE)));
ipcMain.handle('get-settings-defaults', () => SETTINGS_DEFAULTS);
ipcMain.handle('save-global-settings', (event, settings) => {
    const rawSettings = loadJsonFile(SETTINGS_FILE);
    const oldSettings = withDefaults(rawSettings);
    const result = saveJsonFile(SETTINGS_FILE, mergeSettings(rawSettings, settings));

    if (typeof settings.startAtLogin === 'boolean') {
        applyStartAtLogin(settings.startAtLogin);
    }
    if (settings.updateIntervalHours !== undefined) {
        scheduleUpdateChecks();
    }
    if (typeof settings.closeToTray === 'boolean') {
        applyTray();
    }

    // Handle Discord RPC toggle
    if (settings.discordRPCEnabled === true && oldSettings.discordRPCEnabled !== true) {
        console.log('[Main] Discord RPC enabled by user');
        DiscordService.init();
    } else if (settings.discordRPCEnabled === false && oldSettings.discordRPCEnabled !== false) {
        console.log('[Main] Discord RPC disabled by user');
        DiscordService.shutdown();
    }

    return result;
});

ipcMain.handle('get-downloads', () => loadJsonFile(DOWNLOADS_FILE, []));
ipcMain.handle('save-downloads', (event, downloads) => saveJsonFile(DOWNLOADS_FILE, downloads));

// --- Library Persistence ---
ipcMain.handle('get-library', () => loadJsonFile(LIBRARY_FILE, []));
ipcMain.handle('save-library', (event, library) => saveJsonFile(LIBRARY_FILE, library));

// Download cover image for offline support
ipcMain.handle('download-cover-image', async (event, { gameId, coverImageUrl }) => {
    const localPath = await downloadCoverImage(gameId, coverImageUrl);
    return { success: !!localPath, localPath };
});

// Select custom game background image from local files
ipcMain.handle('select-game-background', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Game Background Image',
        properties: ['openFile'],
        filters: [
            { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }
        ]
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
});

// Save local game background into user data directory
ipcMain.handle('save-game-background', async (event, { gameId, sourcePath }) => {
    try {
        if (!sourcePath || !fs.existsSync(sourcePath)) {
            return { success: false, error: 'Source file does not exist' };
        }
        const backgroundsDir = path.join(USER_DATA_DIR, 'game-backgrounds');
        if (!fs.existsSync(backgroundsDir)) {
            fs.mkdirSync(backgroundsDir, { recursive: true });
        }

        const ext = path.extname(sourcePath).toLowerCase() || '.jpg';
        const targetFilename = `${gameId}_bg_${Date.now()}${ext}`;
        const targetPath = path.join(backgroundsDir, targetFilename);

        // Remove old background files for this gameId
        try {
            const files = fs.readdirSync(backgroundsDir);
            for (const file of files) {
                if (file.startsWith(`${gameId}_bg_`)) {
                    fs.unlinkSync(path.join(backgroundsDir, file));
                }
            }
        } catch (cleanupErr) {
            console.warn('Failed to clean up old background:', cleanupErr);
        }

        fs.copyFileSync(sourcePath, targetPath);
        console.log(`[Library] Saved custom background for game ${gameId}: ${targetPath}`);
        return { success: true, localPath: targetPath };
    } catch (err) {
        console.error('Failed to save game background:', err);
        return { success: false, error: err.message };
    }
});

// Download and save remote game background into user data directory
ipcMain.handle('download-game-background', async (event, { gameId, imageUrl }) => {
    try {
        if (!imageUrl || !imageUrl.startsWith('http')) {
            return { success: false, error: 'Invalid URL' };
        }
        const backgroundsDir = path.join(USER_DATA_DIR, 'game-backgrounds');
        if (!fs.existsSync(backgroundsDir)) {
            fs.mkdirSync(backgroundsDir, { recursive: true });
        }

        const urlObj = new URL(imageUrl);
        const ext = path.extname(urlObj.pathname).toLowerCase() || '.jpg';
        const targetFilename = `${gameId}_bg_${Date.now()}${ext}`;
        const targetPath = path.join(backgroundsDir, targetFilename);

        // Remove old background files for this gameId
        try {
            const files = fs.readdirSync(backgroundsDir);
            for (const file of files) {
                if (file.startsWith(`${gameId}_bg_`)) {
                    fs.unlinkSync(path.join(backgroundsDir, file));
                }
            }
        } catch (cleanupErr) {
            console.warn('Failed to clean up old background:', cleanupErr);
        }

        const response = await fetch(imageUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status} failed to download image`);
        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(targetPath, buffer);

        console.log(`[Library] Downloaded custom background for game ${gameId}: ${targetPath}`);
        return { success: true, localPath: targetPath };
    } catch (err) {
        console.error('Failed to download game background:', err);
        return { success: false, error: err.message };
    }
});

// Remove custom game background
ipcMain.handle('remove-game-background', async (event, { gameId }) => {
    try {
        const backgroundsDir = path.join(USER_DATA_DIR, 'game-backgrounds');
        if (fs.existsSync(backgroundsDir)) {
            const files = fs.readdirSync(backgroundsDir);
            for (const file of files) {
                if (file.startsWith(`${gameId}_bg_`)) {
                    fs.unlinkSync(path.join(backgroundsDir, file));
                }
            }
        }
        console.log(`[Library] Removed custom background for game ${gameId}`);
        return { success: true };
    } catch (err) {
        console.error('Failed to remove game background:', err);
        return { success: false, error: err.message };
    }
});

// Move archive to archives subfolder
ipcMain.handle('move-archive-to-storage', async (event, { sourcePath, filename }) => {
    try {
        const destPath = path.join(ARCHIVES_DIR, filename);

        // If source and dest are the same, no need to move
        if (sourcePath === destPath) return { success: true, newPath: destPath };

        // Check if source exists
        if (!fs.existsSync(sourcePath)) {
            console.log('move-archive-to-storage: Source file not found, skipping move:', sourcePath);
            return { success: true, newPath: sourcePath, skipped: true }; // Return success but indicate skipped
        }

        // Ensure destination directory exists
        if (!fs.existsSync(ARCHIVES_DIR)) {
            fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
        }

        // Try rename first (fast, same filesystem)
        try {
            await fs.promises.rename(sourcePath, destPath);
            return { success: true, newPath: destPath };
        } catch (renameErr) {
            // If rename fails (cross-device or other issue), try copy+delete
            if (renameErr.code === 'EXDEV' || renameErr.code === 'ENOENT') {
                console.log('move-archive-to-storage: rename failed, trying copy:', renameErr.code);
                await fs.promises.copyFile(sourcePath, destPath);
                await fs.promises.unlink(sourcePath);
                return { success: true, newPath: destPath };
            }
            throw renameErr;
        }
    } catch (err) {
        console.error('Failed to move archive:', err);
        return { success: false, error: err.message };
    }
});

// Delete a file or directory at a given path.
ipcMain.handle('delete-path', async (event, pathToDelete) => {
    try {
        if (!pathToDelete || typeof pathToDelete !== 'string') {
            return { success: false, error: 'Invalid path provided' };
        }

        // Security: Basic check to prevent deleting critical root directories.
        const restrictedPaths = [app.getPath('home'), app.getPath('userData'), '/'];
        if (restrictedPaths.includes(path.normalize(pathToDelete))) {
            return { success: false, error: 'Deletion of critical system path is not allowed' };
        }

        if (fs.existsSync(pathToDelete)) {
            await fs.promises.rm(pathToDelete, { recursive: true, force: true });
            console.log(`[FS] Deleted path: ${pathToDelete}`);
            return { success: true };
        }
        // If path doesn't exist, it's not an error, the desired state is achieved.
        return { success: true, warning: 'Path did not exist, no action taken.' };
    } catch (err) {
        console.error(`[FS] Failed to delete path '${pathToDelete}':`, err);
        return { success: false, error: err.message };
    }
});

// Check if file exists
ipcMain.handle('file-exists', async (event, filePath) => {
    return fs.existsSync(filePath);
});

ipcMain.handle('get-auth-data', (event, key) => loadJsonFile(AUTH_FILE)[key] || null);
ipcMain.handle('save-auth-data', (event, { key, value }) => {
    const data = loadJsonFile(AUTH_FILE);
    data[key] = value;
    return saveJsonFile(AUTH_FILE, data);
});
ipcMain.handle('remove-auth-data', (event, key) => {
    const data = loadJsonFile(AUTH_FILE);
    delete data[key];
    return saveJsonFile(AUTH_FILE, data);
});

// --- Proton Detection ---
ipcMain.handle('find-installed-protons', async () => {
    const os = require('os');
    const homedir = os.homedir();
    const searchDirs = [
        path.join(homedir, '.local/share/Steam/compatibilitytools.d'),
        path.join(homedir, '.steam/root/compatibilitytools.d'),
        path.join(homedir, '.steam/steam/compatibilitytools.d'),
        path.join(homedir, '.var/app/com.valvesoftware.Steam/data/Steam/compatibilitytools.d'),
        '/usr/share/steam/compatibilitytools.d'
    ];

    const detected = [];

    // Add workspace path for development/testing
    const workspaceProton = path.join(__dirname, '..', 'GE-Proton10-34');
    searchDirs.push(path.dirname(workspaceProton));

    for (const dir of searchDirs) {
        try {
            if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
                const subdirs = fs.readdirSync(dir);
                for (const sub of subdirs) {
                    const fullPath = path.join(dir, sub);
                    const protonBin = path.join(fullPath, 'proton');
                    if (fs.existsSync(protonBin)) {
                        // Check if we already added this one
                        if (!detected.some(d => d.path === fullPath)) {
                            detected.push({
                                name: sub,
                                path: fullPath
                            });
                        }
                    }
                }
            }
        } catch (e) {
            console.warn(`[Main] Error searching Proton in ${dir}:`, e.message);
        }
    }

    return detected;
});

// --- GE-Proton Downloader and Installer ---
let activeProtonDownload = null;

function getProtonGeReleasesFromFeed() {
    return new Promise((resolve, reject) => {
        const request = net.request({
            method: 'GET',
            url: 'https://github.com/GloriousEggroll/proton-ge-custom/releases.atom',
            headers: {
                'User-Agent': 'ChanoX2'
            }
        });

        request.on('response', (response) => {
            let data = '';
            response.on('data', (chunk) => {
                data += chunk.toString();
            });

            response.on('end', () => {
                try {
                    if (response.statusCode === 200) {
                        const entries = [];
                        const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
                        let match;
                        const isArm64 = process.arch === 'arm64';
                        while ((match = entryRegex.exec(data)) !== null) {
                            const entryContent = match[1];
                            const linkMatch = entryContent.match(/href="[^"]*\/releases\/tag\/([^"]+)"/);
                            const titleMatch = entryContent.match(/<title>([^<]+)<\/title>/);
                            const updatedMatch = entryContent.match(/<updated>([^<]+)<\/updated>/);
                            if (linkMatch) {
                                const tagName = linkMatch[1];
                                const name = titleMatch ? titleMatch[1] : tagName;
                                const publishedAt = updatedMatch ? updatedMatch[1] : new Date().toISOString();
                                const tarFilename = isArm64 ? `${tagName}-aarch64.tar.gz` : `${tagName}.tar.gz`;
                                entries.push({
                                    tagName,
                                    name,
                                    publishedAt,
                                    tarUrl: `https://github.com/GloriousEggroll/proton-ge-custom/releases/download/${tagName}/${tarFilename}`,
                                    size: 0
                                });
                            }
                        }
                        if (entries.length > 0) {
                            resolve(entries);
                        } else {
                            reject(new Error('No releases parsed from the Atom feed.'));
                        }
                    } else {
                        reject(new Error(`GitHub feed error: status ${response.statusCode}`));
                    }
                } catch (err) {
                    reject(err);
                }
            });
        });

        request.on('error', (err) => {
            reject(err);
        });

        request.end();
    });
}

ipcMain.handle('get-proton-ge-releases', async () => {
    try {
        return await new Promise((resolve, reject) => {
            const request = net.request({
                method: 'GET',
                url: 'https://api.github.com/repos/GloriousEggroll/proton-ge-custom/releases',
                headers: {
                    'User-Agent': 'ChanoX2'
                }
            });

            request.on('response', (response) => {
                let data = '';
                response.on('data', (chunk) => {
                    data += chunk.toString();
                });

                response.on('end', () => {
                    try {
                        if (response.statusCode === 200) {
                            const releases = JSON.parse(data);
                            const isArm64 = process.arch === 'arm64';
                            const formatted = releases.map(r => {
                                const tarAsset = r.assets.find(a => {
                                    const name = a.name.toLowerCase();
                                    if (!name.endsWith('.tar.gz')) return false;
                                    const isArmAsset = name.includes('aarch64') || name.includes('arm64') || name.includes('arm');
                                    if (isArm64) {
                                        return isArmAsset;
                                    } else {
                                        return !isArmAsset;
                                    }
                                }) || r.assets.find(a => a.name.endsWith('.tar.gz'));
                                return {
                                    tagName: r.tag_name,
                                    name: r.name,
                                    publishedAt: r.published_at,
                                    tarUrl: tarAsset ? tarAsset.browser_download_url : null,
                                    size: tarAsset ? tarAsset.size : 0
                                };
                            }).filter(r => r.tarUrl !== null);
                            resolve(formatted);
                        } else {
                            reject(new Error(`GitHub API error: status ${response.statusCode}`));
                        }
                    } catch (err) {
                        reject(err);
                    }
                });
            });

            request.on('error', (err) => {
                reject(err);
            });

            request.end();
        });
    } catch (apiError) {
        console.warn('[Main] GitHub REST API failed, falling back to RSS Atom feed:', apiError.message);
        try {
            return await getProtonGeReleasesFromFeed();
        } catch (feedError) {
            console.error('[Main] Both GitHub API and RSS feed failed:', feedError.message);
            throw apiError;
        }
    }
});

ipcMain.handle('download-and-install-proton-ge', async (event, { tagName, downloadUrl }) => {
    if (activeProtonDownload) {
        return { success: false, error: 'Another Proton installation is currently in progress.' };
    }

    const compatibilitytoolsDir = path.join(HOME_DIR, '.local/share/Steam/compatibilitytools.d');

    try {
        if (!fs.existsSync(compatibilitytoolsDir)) {
            fs.mkdirSync(compatibilitytoolsDir, { recursive: true });
        }
    } catch (err) {
        return { success: false, error: `Failed to create compatibility directory: ${err.message}` };
    }

    const tempFileName = `${tagName}.tar.gz.tmp`;
    const tempFilePath = path.join(compatibilitytoolsDir, tempFileName);
    const finalFilePath = path.join(compatibilitytoolsDir, `${tagName}.tar.gz`);

    return new Promise((resolve) => {
        try {
            const file = fs.createWriteStream(tempFilePath);

            const request = net.request({
                url: downloadUrl,
                method: 'GET',
                redirect: 'follow'
            });

            activeProtonDownload = request;

            let downloadedBytes = 0;
            let totalBytes = 0;

            request.on('response', (response) => {
                if (response.statusCode !== 200) {
                    file.close();
                    fs.unlink(tempFilePath, () => { });
                    activeProtonDownload = null;
                    resolve({ success: false, error: `Download failed with status: ${response.statusCode}` });
                    return;
                }

                totalBytes = parseInt(response.headers['content-length'], 10) || 0;
                response.pipe(file);

                response.on('data', (chunk) => {
                    downloadedBytes += chunk.length;
                    if (totalBytes > 0 && mainWindow && !mainWindow.isDestroyed()) {
                        const percent = Math.round((downloadedBytes / totalBytes) * 100);
                        mainWindow.webContents.send('proton-download-progress', {
                            version: tagName,
                            percent,
                            downloadedBytes,
                            totalBytes,
                            status: 'downloading'
                        });
                    }
                });

                response.on('error', (err) => {
                    console.error('[ProtonInstaller] Response error:', err);
                    file.close();
                    fs.unlink(tempFilePath, () => { });
                    activeProtonDownload = null;
                    resolve({ success: false, error: err.message });
                });
            });

            request.on('error', (err) => {
                console.error('[ProtonInstaller] Request error:', err);
                if (!file.destroyed) file.close();
                fs.unlink(tempFilePath, () => { });
                activeProtonDownload = null;
                resolve({ success: false, error: err.message });
            });

            file.on('finish', async () => {
                file.close();
                activeProtonDownload = null;

                try {
                    if (fs.existsSync(tempFilePath)) {
                        fs.renameSync(tempFilePath, finalFilePath);
                    }

                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('proton-download-progress', {
                            version: tagName,
                            percent: 100,
                            downloadedBytes: totalBytes,
                            totalBytes: totalBytes,
                            status: 'extracting'
                        });
                    }

                    console.log(`[ProtonInstaller] Extracting ${finalFilePath} to ${compatibilitytoolsDir}...`);
                    await ExtractorService.extractArchive(finalFilePath, compatibilitytoolsDir);

                    fs.unlinkSync(finalFilePath);

                    console.log(`[ProtonInstaller] Successfully installed ${tagName}!`);

                    let installedPath = path.join(compatibilitytoolsDir, tagName);
                    try {
                        const subdirs = fs.readdirSync(compatibilitytoolsDir);
                        const matchedDir = subdirs.find(sub => {
                            const fullPath = path.join(compatibilitytoolsDir, sub);
                            try {
                                if (!fs.statSync(fullPath).isDirectory()) return false;
                                if (sub === tagName || sub.startsWith(tagName + '-')) {
                                    return fs.existsSync(path.join(fullPath, 'proton'));
                                }
                            } catch (e) {
                                return false;
                            }
                            return false;
                        });
                        if (matchedDir) {
                            installedPath = path.join(compatibilitytoolsDir, matchedDir);
                            console.log(`[ProtonInstaller] Detected actual extracted folder: ${matchedDir}`);
                        }
                    } catch (scanErr) {
                        console.warn('[ProtonInstaller] Failed to scan compatibilitytoolsDir for actual path:', scanErr.message);
                    }

                    // Safety measure: Ensure the proton binary has execute permission
                    try {
                        const protonBinPath = path.join(installedPath, 'proton');
                        if (fs.existsSync(protonBinPath)) {
                            fs.chmodSync(protonBinPath, '755');
                        }
                    } catch (chmodErr) {
                        console.warn('[ProtonInstaller] Failed to set execute permission on proton script:', chmodErr.message);
                    }

                    resolve({ success: true, path: installedPath });

                } catch (err) {
                    console.error('[ProtonInstaller] Post-download error:', err);
                    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
                    if (fs.existsSync(finalFilePath)) fs.unlinkSync(finalFilePath);
                    resolve({ success: false, error: `Installation/extraction failed: ${err.message}` });
                }
            });

            file.on('error', (err) => {
                console.error('[ProtonInstaller] File write error:', err);
                fs.unlink(tempFilePath, () => { });
                activeProtonDownload = null;
                resolve({ success: false, error: err.message });
            });

            request.end();

        } catch (err) {
            console.error('[ProtonInstaller] Init error:', err);
            activeProtonDownload = null;
            if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
            resolve({ success: false, error: err.message });
        }
    });
});

ipcMain.handle('cancel-proton-download', async () => {
    if (activeProtonDownload) {
        try {
            activeProtonDownload.abort();
        } catch (e) {
            // ignore
        }
        activeProtonDownload = null;
        return { success: true };
    }
    return { success: false, error: 'No active download' };
});

// --- Bottles CLI Integration ---
ipcMain.handle('list-bottles', async () => {
    try {
        const { execSync } = require('child_process');
        const output = execSync('bottles-cli list bottles 2>/dev/null', { encoding: 'utf8', timeout: 10000 });
        // Parse output like: "Found 1 bottles:\n- GAME\n- Another Bottle"
        const lines = output.split('\n');
        const bottles = [];
        for (const line of lines) {
            const match = line.match(/^-\s+(.+)$/);
            if (match) {
                bottles.push(match[1].trim());
            }
        }
        return { success: true, bottles };
    } catch (error) {
        console.log('bottles-cli not found or failed:', error.message);
        return { success: false, bottles: [], error: error.message };
    }
});

// --- Winetricks Integration ---
const WINETRICKS_PACKAGES = [
    { id: 'vcrun2022', name: 'Visual C++ 2015-2022', category: 'dlls', description: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)' },
    { id: 'vcrun2019', name: 'Visual C++ 2019', category: 'dlls', description: 'Microsoft Visual C++ 2019 Redistributable' },
    { id: 'vcrun2017', name: 'Visual C++ 2017', category: 'dlls', description: 'Microsoft Visual C++ 2017 Redistributable' },
    { id: 'vcrun2015', name: 'Visual C++ 2015', category: 'dlls', description: 'Microsoft Visual C++ 2015 Redistributable' },
    { id: 'vcrun2013', name: 'Visual C++ 2013', category: 'dlls', description: 'Microsoft Visual C++ 2013 Redistributable' },
    { id: 'vcrun2012', name: 'Visual C++ 2012', category: 'dlls', description: 'Microsoft Visual C++ 2012 Redistributable' },
    { id: 'vcrun2010', name: 'Visual C++ 2010', category: 'dlls', description: 'Microsoft Visual C++ 2010 Redistributable' },
    { id: 'dxvk', name: 'DXVK', category: 'dlls', description: 'Vulkan-based D3D9/D3D10/D3D11 implementation for better performance' },
    { id: 'dotnet48', name: '.NET Framework 4.8', category: 'dlls', description: 'Microsoft .NET Framework 4.8' },
    { id: 'dotnet40', name: '.NET Framework 4.0', category: 'dlls', description: 'Microsoft .NET Framework 4.0' },
    { id: 'd3dx9', name: 'DirectX 9', category: 'dlls', description: 'All d3dx9 DLLs from DirectX 9' },
    { id: 'd3dx10', name: 'DirectX 10', category: 'dlls', description: 'All d3dx10 DLLs from DirectX 10' },
    { id: 'd3dx11_43', name: 'DirectX 11', category: 'dlls', description: 'd3dx11_43 DLL from DirectX SDK' },
    { id: 'd3dcompiler_47', name: 'D3D Compiler 47', category: 'dlls', description: 'd3dcompiler_47.dll' },
    { id: 'xact', name: 'XACT', category: 'dlls', description: 'MS XACT Engine (x3daudio, xapofx)' },
    { id: 'xact_x64', name: 'XACT x64', category: 'dlls', description: 'MS XACT Engine 64-bit' },
    { id: 'physx', name: 'PhysX', category: 'dlls', description: 'NVIDIA PhysX engine' },
    { id: 'corefonts', name: 'Core Fonts', category: 'fonts', description: 'Microsoft core fonts (Arial, Times, etc.)' },
    { id: 'tahoma', name: 'Tahoma', category: 'fonts', description: 'Microsoft Tahoma font' },
    { id: 'cjkfonts', name: 'CJK Fonts', category: 'fonts', description: 'Chinese, Japanese, Korean fonts' }
];

// Running winetricks installations (for progress tracking)
let activeWinetricksProcess = null;

ipcMain.handle('check-winetricks-installed', async () => {
    try {
        const { execSync } = require('child_process');
        const output = execSync('winetricks --version 2>&1', { encoding: 'utf8', timeout: 5000 });
        const version = output.trim().split('\n')[0];
        return { installed: true, version };
    } catch (error) {
        console.log('winetricks not found:', error.message);
        return { installed: false };
    }
});

ipcMain.handle('get-winetricks-packages', async () => {
    return WINETRICKS_PACKAGES;
});

ipcMain.handle('install-winetricks-package', async (event, { packageId, winePrefix }) => {
    // Cancel any existing installation
    if (activeWinetricksProcess) {
        try {
            activeWinetricksProcess.kill('SIGTERM');
        } catch (e) { /* ignore */ }
        activeWinetricksProcess = null;
    }

    return new Promise((resolve) => {
        try {
            const env = { ...process.env };

            // Set wine prefix if provided
            if (winePrefix) {
                env.WINEPREFIX = winePrefix;
            }

            // Run winetricks in unattended mode
            const args = ['-q', packageId];

            console.log('[winetricks] Installing:', packageId, winePrefix ? `(prefix: ${winePrefix})` : '(default prefix)');

            activeWinetricksProcess = spawn('winetricks', args, {
                env,
                stdio: ['ignore', 'pipe', 'pipe']
            });

            let output = '';
            let errorOutput = '';

            activeWinetricksProcess.stdout.on('data', (data) => {
                const text = data.toString();
                output += text;
                // Send progress to renderer
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('winetricks-progress', { output: text, packageId });
                }
            });

            activeWinetricksProcess.stderr.on('data', (data) => {
                const text = data.toString();
                errorOutput += text;
                // Also send stderr as progress
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('winetricks-progress', { output: text, packageId, isError: true });
                }
            });

            activeWinetricksProcess.on('close', (code) => {
                console.log('[winetricks] Process closed with code:', code);
                activeWinetricksProcess = null;

                if (code === 0) {
                    resolve({ success: true, package: packageId });
                } else {
                    resolve({
                        success: false,
                        package: packageId,
                        error: errorOutput || `Process exited with code ${code}`
                    });
                }
            });

            activeWinetricksProcess.on('error', (err) => {
                console.error('[winetricks] Spawn error:', err.message);
                activeWinetricksProcess = null;
                resolve({ success: false, package: packageId, error: err.message });
            });

        } catch (error) {
            console.error('[winetricks] Error:', error.message);
            resolve({ success: false, package: packageId, error: error.message });
        }
    });
});

ipcMain.handle('cancel-winetricks-install', async () => {
    if (activeWinetricksProcess) {
        try {
            activeWinetricksProcess.kill('SIGTERM');
            activeWinetricksProcess = null;
            return { success: true };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }
    return { success: true };
});

// --- NST Add-on Integration ---
const LINGO_CONFIG_PATH = path.join(HOME_DIR, '.config', 'lingo', 'settings.ini');
const LEGACY_NST_CONFIG_PATH = path.join(HOME_DIR, '.config', 'NST', 'NST.ini');
const LINGO_PLUGIN_SETTINGS_PATH = path.join(HOME_DIR, '.config', 'lingo', 'PluginSettings.ini');
const LEGACY_NST_PLUGIN_SETTINGS_PATH = path.join(HOME_DIR, '.config', 'NST', 'PluginSettings.ini');

function getPrimaryConfigPath() {
    if (fs.existsSync(LINGO_CONFIG_PATH)) return LINGO_CONFIG_PATH;
    if (fs.existsSync(LEGACY_NST_CONFIG_PATH)) return LEGACY_NST_CONFIG_PATH;
    return LINGO_CONFIG_PATH;
}

function getPrimaryPluginSettingsPath() {
    if (fs.existsSync(LINGO_PLUGIN_SETTINGS_PATH)) return LINGO_PLUGIN_SETTINGS_PATH;
    if (fs.existsSync(LEGACY_NST_PLUGIN_SETTINGS_PATH)) return LEGACY_NST_PLUGIN_SETTINGS_PATH;
    return LINGO_PLUGIN_SETTINGS_PATH;
}

async function handleGetLingoConfig() {
    try {
        const configPath = getPrimaryConfigPath();
        const ini = parseIni(fs.readFileSync(configPath, 'utf-8'));
        return { success: true, general: ini['General'] || {} };
    } catch {
        return { success: true, general: {}, exists: false };
    }
}
ipcMain.handle('lingo-get-config', handleGetLingoConfig);
ipcMain.handle('nst-get-config', handleGetLingoConfig);

async function handleSetLlmSettings(event, { provider, apiKey, baseUrl, model }) {
    try {
        const configPath = getPrimaryConfigPath();
        const raw = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf-8') : '[General]\n';
        const ini = parseIni(raw);
        ini.General = ini.General || {};
        if (provider !== undefined) ini.General.llmProvider = provider;
        if (apiKey !== undefined) ini.General.llmApiKey = apiKey;
        if (baseUrl !== undefined) ini.General.llmBaseUrl = baseUrl;
        if (model !== undefined) ini.General.llmModel = model;
        fs.mkdirSync(path.dirname(configPath), { recursive: true });
        fs.writeFileSync(configPath, serializeIni(ini), 'utf-8');
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}
ipcMain.handle('lingo-set-llm-settings', handleSetLlmSettings);
ipcMain.handle('nst-set-llm-settings', handleSetLlmSettings);

async function handleSetPluginSetting(event, { pluginFile, key, value }) {
    try {
        const settingsPath = getPrimaryPluginSettingsPath();
        const raw = fs.existsSync(settingsPath)
            ? fs.readFileSync(settingsPath, 'utf-8') : '[Plugins]\n';
        const ini = parseIni(raw);
        ini.Plugins = ini.Plugins || {};
        ini.Plugins[`${pluginFile}\\settings\\${key}`] = value ?? '';
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, serializeIni(ini), 'utf-8');
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}
ipcMain.handle('lingo-set-plugin-setting', handleSetPluginSetting);
ipcMain.handle('nst-set-plugin-setting', handleSetPluginSetting);

// --- Lingo / NST CLI Integration ---
function resolveLingoCliPath(customPath) {
    if (customPath && fs.existsSync(customPath)) {
        return customPath;
    }

    // 1. Check settings.json for configured path
    try {
        const settings = loadJsonFile(SETTINGS_FILE, {});
        if (settings.lingoExecutablePath && fs.existsSync(settings.lingoExecutablePath)) {
            return settings.lingoExecutablePath;
        }
        if (settings.nstExecutablePath && fs.existsSync(settings.nstExecutablePath)) {
            return settings.nstExecutablePath;
        }
    } catch (_) {}

    const isWin = process.platform === 'win32';
    const binaryNames = isWin ? ['lingo.exe', 'nst.exe'] : ['lingo', 'nst'];

    // 2. Managed binaries inside app userData/bin
    for (const binName of binaryNames) {
        const managed = path.join(USER_DATA_DIR, 'bin', binName);
        if (fs.existsSync(managed)) return managed;
    }

    // 3. User local bin (~/.local/bin)
    for (const binName of binaryNames) {
        const localBin = path.join(HOME_DIR, '.local', 'bin', binName);
        if (fs.existsSync(localBin)) return localBin;
    }

    // 4. Standard system directories
    const sysDirs = ['/usr/local/bin', '/usr/bin', '/opt/lingo/bin', '/opt/nst/bin'];
    for (const dir of sysDirs) {
        for (const binName of binaryNames) {
            const sysPath = path.join(dir, binName);
            if (fs.existsSync(sysPath)) return sysPath;
        }
    }

    // 5. Look in PATH environment variable via which/where
    try {
        const cmd = isWin ? 'where' : 'which';
        for (const binName of binaryNames) {
            const out = execSync(`${cmd} ${binName}`, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
            const firstLine = out.split(/\r?\n/)[0];
            if (firstLine && fs.existsSync(firstLine)) return firstLine;
        }
    } catch (_) {}

    return null;
}

function resolveLingoDesktopPath(customPath) {
    if (customPath && fs.existsSync(customPath)) {
        return customPath;
    }

    try {
        const settings = loadJsonFile(SETTINGS_FILE, {});
        if (settings.lingoDesktopPath && fs.existsSync(settings.lingoDesktopPath)) {
            return settings.lingoDesktopPath;
        }
    } catch (_) {}

    const isWin = process.platform === 'win32';
    const binaryNames = isWin ? ['lingo-desktop.exe', 'nst-desktop.exe'] : ['lingo-desktop', 'nst-desktop'];

    for (const binName of binaryNames) {
        const managed = path.join(USER_DATA_DIR, 'bin', binName);
        if (fs.existsSync(managed)) return managed;
    }

    for (const binName of binaryNames) {
        const localBin = path.join(HOME_DIR, '.local', 'bin', binName);
        if (fs.existsSync(localBin)) return localBin;
    }

    const sysDirs = ['/usr/local/bin', '/usr/bin', '/opt/lingo/bin', '/opt/nst/bin'];
    for (const dir of sysDirs) {
        for (const binName of binaryNames) {
            const sysPath = path.join(dir, binName);
            if (fs.existsSync(sysPath)) return sysPath;
        }
    }

    try {
        const cmd = isWin ? 'where' : 'which';
        for (const binName of binaryNames) {
            const out = execSync(`${cmd} ${binName}`, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
            const firstLine = out.split(/\r?\n/)[0];
            if (firstLine && fs.existsSync(firstLine)) return firstLine;
        }
    } catch (_) {}

    return null;
}

function getLingoVersion(executablePath) {
    try {
        const out = execSync(`"${executablePath}" version`, { encoding: 'utf-8', timeout: 5000, stdio: ['pipe', 'pipe', 'ignore'] });
        return out.trim();
    } catch (e) {
        return 'unknown';
    }
}

async function handleCheckLingoCli() {
    const binPath = resolveLingoCliPath();
    if (!binPath) {
        return { installed: false };
    }
    const version = getLingoVersion(binPath);
    return { installed: true, path: binPath, version };
}
ipcMain.handle('check-lingo-cli', handleCheckLingoCli);
ipcMain.handle('check-nst-cli', handleCheckLingoCli);

async function handleDownloadAndInstallLingo(event) {
    try {
        const binDir = path.join(USER_DATA_DIR, 'bin');
        fs.mkdirSync(binDir, { recursive: true });

        const isWin = process.platform === 'win32';
        const isMac = process.platform === 'darwin';
        const osName = isWin ? 'windows' : isMac ? 'darwin' : 'linux';
        const archName = process.arch === 'arm64' ? 'arm64' : 'amd64';

        // 1. Try finding release asset from ProjectErotic/Lingo-Translate or NST-Ghost/NST-V2
        const repos = ['ProjectErotic/Lingo-Translate', 'NST-Ghost/NST-V2'];
        let downloadUrl = null;
        let assetFileName = null;

        for (const repo of repos) {
            try {
                const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
                const jsonText = await new Promise((resolve, reject) => {
                    const req = net.request({ url: apiUrl, method: 'GET', headers: { 'User-Agent': 'ChanoX2' } });
                    let body = '';
                    req.on('response', (res) => {
                        if (res.statusCode !== 200) {
                            reject(new Error(`GitHub API returned ${res.statusCode}`));
                            return;
                        }
                        res.on('data', (d) => body += d.toString());
                        res.on('end', () => resolve(body));
                    });
                    req.on('error', reject);
                    req.end();
                });

                const releaseData = JSON.parse(jsonText);
                if (releaseData.assets && releaseData.assets.length > 0) {
                    const asset = releaseData.assets.find(a => 
                        a.name.includes(osName) && a.name.includes(archName) && (a.name.endsWith('.tar.gz') || a.name.endsWith('.zip'))
                    ) || releaseData.assets.find(a => 
                        a.name.includes(osName) && (a.name.endsWith('.tar.gz') || a.name.endsWith('.zip'))
                    );
                    if (asset) {
                        downloadUrl = asset.browser_download_url;
                        assetFileName = asset.name;
                        break;
                    }
                }
            } catch (err) {
                console.warn(`[download-and-install-lingo] Release lookup failed for ${repo}:`, err.message);
            }
        }

        // Fallback default url if GitHub API was blocked/rate-limited
        if (!downloadUrl) {
            const ext = isWin ? 'zip' : 'tar.gz';
            downloadUrl = `https://github.com/ProjectErotic/Lingo-Translate/releases/download/v2.0.0/nst-v2.0.0-${osName}-${archName}.${ext}`;
            assetFileName = `lingo-${osName}-${archName}.${ext}`;
        }

        const tempDir = path.join(USER_DATA_DIR, 'temp-lingo');
        fs.mkdirSync(tempDir, { recursive: true });
        const archivePath = path.join(tempDir, assetFileName);

        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('lingo-download-progress', { status: 'downloading', percent: 20 });
            mainWindow.webContents.send('nst-download-progress', { status: 'downloading', percent: 20 });
        }

        console.log(`[download-and-install-lingo] Downloading from ${downloadUrl}...`);
        await downloadFile(downloadUrl, archivePath);

        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('lingo-download-progress', { status: 'extracting', percent: 70 });
            mainWindow.webContents.send('nst-download-progress', { status: 'extracting', percent: 70 });
        }

        console.log(`[download-and-install-lingo] Extracting archive...`);
        const extractedDir = path.join(tempDir, 'extracted');
        fs.mkdirSync(extractedDir, { recursive: true });
        await ExtractorService.extractArchive(archivePath, extractedDir);

        // Find binaries in extracted directory
        const binTargetName = isWin ? 'lingo.exe' : 'lingo';
        const legacyTargetName = isWin ? 'nst.exe' : 'nst';
        const desktopTargetName = isWin ? 'lingo-desktop.exe' : 'lingo-desktop';
        const desktopLegacyName = isWin ? 'nst-desktop.exe' : 'nst-desktop';
        let foundBin = null;
        let foundDesktopBin = null;

        function findFileRecursive(dir) {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    findFileRecursive(full);
                } else {
                    if (entry.name === binTargetName || entry.name === legacyTargetName) {
                        if (!foundBin) foundBin = full;
                    }
                    if (entry.name === desktopTargetName || entry.name === desktopLegacyName) {
                        if (!foundDesktopBin) foundDesktopBin = full;
                    }
                }
            }
        }
        findFileRecursive(extractedDir);

        if (!foundBin) {
            throw new Error(`Could not find executable in extracted archive.`);
        }

        const finalCliPath = path.join(binDir, binTargetName);
        fs.copyFileSync(foundBin, finalCliPath);
        if (!isWin) {
            fs.chmodSync(finalCliPath, '755');
        }

        // Also create backward-compat copy/symlink as nst
        const finalLegacyPath = path.join(binDir, legacyTargetName);
        try {
            if (!isWin) {
                if (fs.existsSync(finalLegacyPath)) fs.unlinkSync(finalLegacyPath);
                fs.symlinkSync(finalCliPath, finalLegacyPath);
            } else {
                fs.copyFileSync(foundBin, finalLegacyPath);
            }
        } catch (_) {}

        // Install desktop GUI binary if present in archive
        if (foundDesktopBin) {
            const finalDesktopPath = path.join(binDir, desktopTargetName);
            fs.copyFileSync(foundDesktopBin, finalDesktopPath);
            if (!isWin) {
                fs.chmodSync(finalDesktopPath, '755');
            }
            const finalLegacyDesktopPath = path.join(binDir, desktopLegacyName);
            try {
                if (!isWin) {
                    if (fs.existsSync(finalLegacyDesktopPath)) fs.unlinkSync(finalLegacyDesktopPath);
                    fs.symlinkSync(finalDesktopPath, finalLegacyDesktopPath);
                } else {
                    fs.copyFileSync(foundDesktopBin, finalLegacyDesktopPath);
                }
            } catch (_) {}
        }

        // Cleanup
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_) {}

        const version = getLingoVersion(finalCliPath);

        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('lingo-download-progress', { status: 'complete', percent: 100 });
            mainWindow.webContents.send('nst-download-progress', { status: 'complete', percent: 100 });
        }

        return { success: true, path: finalCliPath, version };
    } catch (err) {
        console.error('[download-and-install-lingo] Error:', err.message);
        return { success: false, error: err.message };
    }
}
ipcMain.handle('download-and-install-lingo', handleDownloadAndInstallLingo);
ipcMain.handle('download-and-install-nst', handleDownloadAndInstallLingo);

async function handleOpenLingoCli(event, { projectPath, engine, outputPath, nstExecutablePath, lingoExecutablePath, title, coverImage }) {
    try {
        const executablePath = lingoExecutablePath || nstExecutablePath;
        const nstPath = resolveLingoCliPath(executablePath);
        const desktopPath = resolveLingoDesktopPath();

        // 1. If batch translation (outputPath provided)
        if (outputPath) {
            if (!nstPath || !fs.existsSync(nstPath)) {
                return {
                    success: false,
                    error: 'ไม่พบโปรแกรม Lingo Translate ในเครื่อง กรุณาติดตั้งหรือดาวน์โหลดผ่านเมนูตั้งค่า',
                    notInstalled: true
                };
            }

            if (process.platform !== 'win32') {
                try {
                    fs.chmodSync(nstPath, '755');
                } catch (chmodErr) {
                    console.warn('[open-lingo-cli] Could not set permissions:', chmodErr.message);
                }
            }

            const args = ['-e', engine || 'rpgm', '-p', projectPath, '--output', outputPath];
            console.log('[open-lingo-cli] Launching Lingo batch translate:', { nstPath, args });

            return new Promise((resolve) => {
                const subprocess = spawn(nstPath, args, { stdio: 'pipe' });
                let outputLog = '';
                let errorLog = '';

                subprocess.stdout.on('data', (data) => {
                    const text = data.toString();
                    outputLog += text;
                    console.log(`[Lingo stdout]: ${text.trim()}`);
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('lingo-output', text);
                        mainWindow.webContents.send('nst-output', text);
                    }
                });

                subprocess.stderr.on('data', (data) => {
                    const text = data.toString();
                    errorLog += text;
                    console.error(`[Lingo stderr]: ${text.trim()}`);
                });

                subprocess.on('close', async (code) => {
                    console.log(`[Lingo] Process exited with code ${code}`);

                    if (code === 0) {
                        if (fs.existsSync(outputPath)) {
                            try {
                                const library = loadJsonFile(LIBRARY_FILE, []);
                                const isDuplicate = library.some(item => item.extractedPath === outputPath);
                                if (!isDuplicate) {
                                    const newGame = {
                                        id: Date.now(),
                                        title: title || `${path.basename(projectPath)} (Translated)`,
                                        extractedPath: outputPath,
                                        addedAt: new Date().toISOString(),
                                        engine: engine,
                                        coverImage: coverImage || null,
                                        isMod: true
                                    };

                                    library.push(newGame);
                                    saveJsonFile(LIBRARY_FILE, library);

                                    console.log('[open-lingo-cli] Automatically added to library:', newGame.title);

                                    if (mainWindow && !mainWindow.isDestroyed()) {
                                        mainWindow.webContents.send('library-updated');
                                    }
                                } else {
                                    console.log('[open-lingo-cli] Game already in library, skipping add.');
                                }

                                resolve({ success: true, logs: outputLog });
                            } catch (libErr) {
                                console.error('[open-lingo-cli] Failed to add to library:', libErr);
                                resolve({ success: true, logs: outputLog, warning: 'Failed to add to library' });
                            }
                        } else {
                            resolve({ success: true, logs: outputLog, warning: 'Output path not found' });
                        }
                    } else {
                        resolve({ success: false, error: `Lingo process exited with code ${code}`, logs: outputLog, errorLogs: errorLog });
                    }
                });

                subprocess.on('error', (err) => {
                    console.error('[open-lingo-cli] Spawn error:', err.message);
                    resolve({ success: false, error: err.message });
                });
            });
        }

        // 2. Interactive GUI Mode (no outputPath) - Open Lingo GUI for translation
        const wsFile = path.join(projectPath, 'workspace.nst');
        const resolvedHomeWs = path.join(HOME_DIR, '.lingo', `${path.basename(path.resolve(projectPath))}.nst`);
        const isExtracted = fs.existsSync(wsFile) || fs.existsSync(resolvedHomeWs);

        // If not yet extracted and CLI is available, perform extraction first so user gets real-time progress
        if (!isExtracted && nstPath && fs.existsSync(nstPath)) {
            if (process.platform !== 'win32') {
                try {
                    fs.chmodSync(nstPath, '755');
                } catch (_) {}
            }

            console.log('[open-lingo-cli] Extracting game strings before opening GUI...');
            await new Promise((resolve) => {
                const extProc = spawn(nstPath, ['extract', '-p', projectPath, '-e', engine || 'rpgm'], { stdio: 'pipe' });
                extProc.stdout.on('data', (d) => {
                    const text = d.toString();
                    console.log(`[Lingo extract stdout]: ${text.trim()}`);
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('lingo-output', text);
                    }
                });
                extProc.stderr.on('data', (d) => {
                    console.error(`[Lingo extract stderr]: ${d.toString().trim()}`);
                });
                extProc.on('close', () => resolve());
                extProc.on('error', () => resolve());
            });
        }

        // Launch Desktop GUI application
        const guiExecutable = desktopPath || nstPath;
        if (!guiExecutable || !fs.existsSync(guiExecutable)) {
            return {
                success: false,
                error: 'ไม่พบโปรแกรม Lingo Translate ในเครื่อง กรุณาติดตั้งหรือดาวน์โหลดผ่านเมนูตั้งค่า',
                notInstalled: true
            };
        }

        if (process.platform !== 'win32') {
            try {
                fs.chmodSync(guiExecutable, '755');
            } catch (_) {}
        }

        let guiArgs = ['-p', projectPath, '-e', engine || 'rpgm'];
        if (guiExecutable === nstPath && !desktopPath) {
            // CLI fallback: use `lingo app`
            guiArgs = ['app', '-p', projectPath, '-e', engine || 'rpgm'];
        }

        console.log('[open-lingo-cli] Spawning Lingo GUI:', { guiExecutable, guiArgs });

        const child = spawn(guiExecutable, guiArgs, {
            detached: true,
            stdio: 'ignore'
        });
        child.unref();

        return { success: true, opened: true };
    } catch (error) {
        console.error('[open-lingo-cli] Error:', error.message);
        return { success: false, error: error.message };
    }
}
ipcMain.handle('open-lingo-cli', handleOpenLingoCli);
ipcMain.handle('open-nst-cli', handleOpenLingoCli);

// --- PE Architecture Detection Helper ---
function getExeArchitecture(filePath) {
    try {
        if (!fs.existsSync(filePath)) return 'x64';
        const fd = fs.openSync(filePath, 'r');
        const buffer = Buffer.alloc(64);
        fs.readSync(fd, buffer, 0, 64, 0);
        if (buffer.readUInt16LE(0) !== 0x5A4D) { // 'MZ'
            fs.closeSync(fd);
            return 'x64';
        }
        const peOffset = buffer.readUInt32LE(0x3C);
        const peBuffer = Buffer.alloc(24);
        fs.readSync(fd, peBuffer, 0, 24, peOffset);
        fs.closeSync(fd);
        if (peBuffer.readUInt32LE(0) !== 0x00004550) { // 'PE\0\0'
            return 'x64';
        }
        const machine = peBuffer.readUInt16LE(4);
        if (machine === 0x014c) return 'x86';
        if (machine === 0x8664) return 'x64';
    } catch (e) {
        console.error('Failed to read PE architecture:', e);
    }
    return 'x64';
}

// --- Unity Engine Version Detection Helper ---
function getUnityVersion(exePath) {
    try {
        const exeDir = path.dirname(exePath);
        const files = fs.readdirSync(exeDir);
        const dataDir = files.find(f => f.toLowerCase().endsWith('_data') && fs.statSync(path.join(exeDir, f)).isDirectory());
        if (!dataDir) return null;

        const ggPath = path.join(exeDir, dataDir, 'globalgamemanagers');
        if (!fs.existsSync(ggPath)) return null;

        const fd = fs.openSync(ggPath, 'r');
        const buffer = Buffer.alloc(200);
        fs.readSync(fd, buffer, 0, 200, 0);
        fs.closeSync(fd);

        const content = buffer.toString('ascii');
        const match = content.match(/\b\d+\.\d+\.\d+[a-zA-Z0-9-.]+/);
        if (match) {
            return match[0];
        }
    } catch (e) {
        console.error('Error getting Unity version:', e);
    }
    return null;
}


// --- Download File Helper ---
function downloadFile(url, destPath) {
    return new Promise((resolve, reject) => {
        const file = fs.createWriteStream(destPath);
        const request = net.request({
            url,
            method: 'GET',
            redirect: 'follow'
        });
        request.on('response', (response) => {
            if (response.statusCode !== 200) {
                file.close();
                fs.unlink(destPath, () => {});
                reject(new Error(`Download failed: Status ${response.statusCode}`));
                return;
            }
            response.pipe(file);
            response.on('error', (err) => {
                file.close();
                fs.unlink(destPath, () => {});
                reject(err);
            });
        });
        request.on('error', (err) => {
            if (!file.destroyed) file.close();
            fs.unlink(destPath, () => {});
            reject(err);
        });
        file.on('finish', () => {
            file.close();
            resolve();
        });
        file.on('error', (err) => {
            fs.unlink(destPath, () => {});
            reject(err);
        });
        request.end();
    });
}

// --- Auto-Translator IPC Handlers ---
ipcMain.handle('check-auto-translator', async (event, { executablePath }) => {
    try {
        if (!executablePath || !fs.existsSync(executablePath)) {
            return { installed: false };
        }
        const exeDir = path.dirname(executablePath);
        const hasBepInEx = fs.existsSync(path.join(exeDir, 'BepInEx')) && fs.existsSync(path.join(exeDir, 'winhttp.dll'));
        return { installed: hasBepInEx };
    } catch (e) {
        console.error('Error checking auto-translator:', e);
        return { installed: false };
    }
});

function getSdfFontForUnityVersion(version) {
    if (!version) return 'arialuni_sdf_u2018';
    if (version.startsWith('6')) {
        return 'arialuni_sdf_u6000';
    }
    if (version.startsWith('2023') || version.startsWith('2024') || version.startsWith('2025')) {
        return 'arialuni_sdf_u2018';
    }
    if (version.startsWith('2022')) {
        return 'arialuni_sdf_u2022';
    }
    if (version.startsWith('2021')) {
        return 'arialuni_sdf_u2021';
    }
    if (version.startsWith('2019') || version.startsWith('2020')) {
        return 'arialuni_sdf_u2019';
    }
    if (version.startsWith('2018')) {
        return 'arialuni_sdf_u2018';
    }
    return 'arialuni_sdf-u55to2017';
}

ipcMain.handle('install-auto-translator', async (event, { executablePath, targetLanguage, font }) => {
    try {
        if (!executablePath || !fs.existsSync(executablePath)) {
            return { success: false, error: 'Executable path does not exist' };
        }
        const exeDir = path.dirname(executablePath);
        const arch = getExeArchitecture(executablePath);
        const version = getUnityVersion(executablePath);
        const isModernUnity = version && (version.startsWith('6') || version.startsWith('2023') || version.startsWith('2024'));
        console.log(`[install-auto-translator] Game architecture: ${arch}, Unity version: ${version}, Modern Unity: ${isModernUnity} for ${executablePath}`);

        let bepinexUrl;
        if (isModernUnity) {
            bepinexUrl = arch === 'x86'
                ? 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.5/BepInEx_win_x86_5.4.23.5.zip'
                : 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.5/BepInEx_win_x64_5.4.23.5.zip';
        } else {
            bepinexUrl = arch === 'x86'
                ? 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.22/BepInEx_x86_5.4.22.0.zip'
                : 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.22/BepInEx_x64_5.4.22.0.zip';
        }

        const autotranslatorUrl = 'https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.3.0/XUnity.AutoTranslator-BepInEx-5.3.0.zip';
        const fontBundleUrl = 'https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.5.0/TMP_Font_AssetBundles_2025-12-08.7z';

        const tempDir = path.join(USER_DATA_DIR, 'temp-translator');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        const bepinexZip = path.join(tempDir, `BepInEx_${arch}.zip`);
        const translatorZip = path.join(tempDir, 'XUnity.AutoTranslator.zip');
        const fontBundleZip = path.join(tempDir, 'TMP_Font_AssetBundles.7z');

        // 1. Download BepInEx
        console.log(`Downloading BepInEx from ${bepinexUrl}...`);
        await downloadFile(bepinexUrl, bepinexZip);

        // 2. Download AutoTranslator
        console.log(`Downloading XUnity.AutoTranslator from ${autotranslatorUrl}...`);
        await downloadFile(autotranslatorUrl, translatorZip);

        // 3. Download Font Asset Bundles (resolves Thai square boxes/□□□ issue)
        console.log(`Downloading TMP Font Asset Bundles from ${fontBundleUrl}...`);
        await downloadFile(fontBundleUrl, fontBundleZip);

        // 4. Extract BepInEx
        console.log(`Extracting BepInEx to ${exeDir}...`);
        await ExtractorService.extractArchive(bepinexZip, exeDir);

        // 5. Extract AutoTranslator
        console.log(`Extracting XUnity.AutoTranslator to ${exeDir}...`);
        await ExtractorService.extractArchive(translatorZip, exeDir);

        // 6. Extract Font Asset Bundles
        console.log(`Extracting TMP Font Asset Bundles to ${exeDir}...`);
        await ExtractorService.extractArchive(fontBundleZip, exeDir);

        // Download custom font assets if provided
        if (font && font.assets && font.assets.length > 0) {
            for (const asset of font.assets) {
                try {
                    const filename = path.basename(asset.key || asset.url);
                    const destPath = path.join(exeDir, filename);
                    console.log(`Downloading custom font asset from ${asset.url} to ${destPath}...`);
                    await downloadFile(asset.url, destPath);
                } catch (dlErr) {
                    console.error('Failed to download font asset:', dlErr);
                }
            }
        }

        // 7. Configure AutoTranslator
        const configDir = path.join(exeDir, 'BepInEx', 'config');
        if (!fs.existsSync(configDir)) {
            fs.mkdirSync(configDir, { recursive: true });
        }
        const iniPath = path.join(configDir, 'AutoTranslatorConfig.ini');

        let actualTargetLanguage = targetLanguage || 'th';
        let overrideFontName = '';
        let overrideFontSdf = '';

        if (font) {
            overrideFontName = font.name;

            // Find SDF asset. First check if asset metadata specifies isSdf, otherwise fallback to filename heuristics.
            const sdfAsset = font.assets?.find(asset => {
                if (asset.metadata && (asset.metadata.isSdf === true || asset.metadata.assetType === 'TMP_SDF')) {
                    return true;
                }
                const filename = path.basename(asset.key || asset.url).toLowerCase();
                return filename.includes('_sdf') || (
                    !filename.endsWith('.ttf') &&
                    !filename.endsWith('.otf') &&
                    !filename.endsWith('.woff') &&
                    !filename.endsWith('.woff2')
                );
            });

            if (sdfAsset) {
                overrideFontSdf = path.basename(sdfAsset.key || sdfAsset.url);
            } else {
                overrideFontSdf = getSdfFontForUnityVersion(version);
            }

            // Save font metadata locally in the game directory for persistent tracking
            const metaPath = path.join(exeDir, '.chanox_font.json');
            try {
                fs.writeFileSync(metaPath, JSON.stringify({
                    fontId: font.id,
                    fontName: font.name,
                    sdfFileName: overrideFontSdf,
                    targetLanguage: actualTargetLanguage,
                    installedAt: new Date().toISOString()
                }, null, 2));
            } catch (metaErr) {
                console.error('Failed to write .chanox_font.json:', metaErr);
            }
        } else {
            // Check for saved font metadata in game directory first
            const metaPath = path.join(exeDir, '.chanox_font.json');
            let savedFontMeta = null;
            if (fs.existsSync(metaPath)) {
                try {
                    savedFontMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
                } catch (e) {
                    console.error('Failed to parse .chanox_font.json:', e);
                }
            }

            const filesInExeDir = fs.readdirSync(exeDir);
            const customSdfFile = filesInExeDir.find(f =>
                f.toLowerCase().includes('_sdf') && !f.toLowerCase().startsWith('arialuni_sdf')
            );

            const defaultSdf = getSdfFontForUnityVersion(version);
            const hasDefaultSdf = fs.existsSync(path.join(exeDir, defaultSdf));

            if (savedFontMeta && savedFontMeta.sdfFileName && fs.existsSync(path.join(exeDir, savedFontMeta.sdfFileName))) {
                overrideFontName = savedFontMeta.fontName || 'Custom Font';
                overrideFontSdf = savedFontMeta.sdfFileName;
                actualTargetLanguage = targetLanguage || savedFontMeta.targetLanguage || 'th';
            } else if (customSdfFile) {
                overrideFontName = 'Custom Font';
                overrideFontSdf = customSdfFile;
                actualTargetLanguage = targetLanguage || 'th';
            } else if (hasDefaultSdf || fs.existsSync(path.join(exeDir, 'arialuni_sdf_u2018'))) {
                overrideFontName = 'Noto Sans Thai';
                overrideFontSdf = hasDefaultSdf ? defaultSdf : 'arialuni_sdf_u2018';
                actualTargetLanguage = targetLanguage || 'th';
            } else {
                // Absolute worst case fallback: if no SDF font files exist at all on disk for Modern Unity,
                // fallback to English to avoid rendering empty square boxes (□□□).
                if (isModernUnity) {
                    actualTargetLanguage = 'en';
                    overrideFontName = '';
                    overrideFontSdf = '';
                } else {
                    overrideFontName = 'Noto Sans Thai';
                    overrideFontSdf = defaultSdf;
                    actualTargetLanguage = targetLanguage || 'th';
                }
            }
        }

        const iniContent = `[Service]
Endpoint=GoogleTranslate

[General]
Language=${actualTargetLanguage}
FromLanguage=ja

[Language]
From=ja
To=${actualTargetLanguage}

[Behaviour]
MaxTransitiveLookups=3
MaxTranslationsPerPage=100
MinDelayBetweenTransitiveLookups=1
OverrideFont=${overrideFontName}
OverrideFontTextMeshPro=${overrideFontSdf}
FallbackFontTextMeshPro=${overrideFontSdf}

[TextFrameworks]
EnableIMGUI=True
EnableUGUI=True
EnableNGUI=True
EnableTextMeshPro=True
EnableTextMesh=True
EnableFairyGUI=True
`;
        fs.writeFileSync(iniPath, iniContent, 'utf-8');

        // Clean up temp zips
        try {
            fs.unlinkSync(bepinexZip);
            fs.unlinkSync(translatorZip);
            fs.unlinkSync(fontBundleZip);
        } catch (e) {
            // ignore
        }

        return { success: true };
    } catch (error) {
        console.error('Failed to install auto translator:', error);
        return { success: false, error: error.message };
    }
});

ipcMain.handle('uninstall-auto-translator', async (event, { executablePath }) => {
    try {
        if (!executablePath) {
            return { success: false, error: 'Executable path not provided' };
        }
        const exeDir = path.dirname(executablePath);
        const pathsToDelete = [
            path.join(exeDir, 'BepInEx'),
            path.join(exeDir, 'winhttp.dll'),
            path.join(exeDir, 'doorstop_config.ini'),
            path.join(exeDir, 'changelog.txt'),
            path.join(exeDir, '.doorstop_version'),
            path.join(exeDir, 'arialuni_sdf_u2018'),
            path.join(exeDir, 'arialuni_sdf_u2019')
        ];
        for (const p of pathsToDelete) {
            if (fs.existsSync(p)) {
                fs.rmSync(p, { recursive: true, force: true });
            }
        }
        return { success: true };
    } catch (error) {
        console.error('Failed to uninstall auto translator:', error);
        return { success: false, error: error.message };
    }
});

// --- Game Scanning & Launching ---

function scanDir(dir, depth = 0, maxDepth = 3) {
    if (depth > maxDepth) return [];
    let executables = [];
    try {
        const files = fs.readdirSync(dir);
        for (const file of files) {
            if (file === 'PaxHeader' || file === '__MACOSX' || file.startsWith('.')) continue;

            const fullPath = path.join(dir, file);
            try {
                // Use lstat to check for symlinks
                const lstats = fs.lstatSync(fullPath);

                let isDirectory = lstats.isDirectory();
                let targetStats = lstats;

                if (lstats.isSymbolicLink()) {
                    try {
                        targetStats = fs.statSync(fullPath);
                        if (targetStats.isDirectory()) {
                            // Skip symlinked directories to prevent escaping the game folder
                            console.log('Skipping symlinked directory:', fullPath);
                            continue;
                        }
                        // It's a symlink to a file, use targetStats for executable check
                        isDirectory = false;
                    } catch (e) {
                        // Broken symlink, skip
                        continue;
                    }
                }

                // Directory Handling
                if (isDirectory) {
                    // Check if directory itself is a game app (e.g. .app on Mac)
                    if (platformHandler.isGameDirectory) {
                        const gameDir = platformHandler.isGameDirectory(fullPath);
                        if (gameDir) {
                            executables.push({ path: fullPath, type: gameDir.type });
                            continue; // Treat as file, don't recurse inside
                        }
                    }
                    executables = executables.concat(scanDir(fullPath, depth + 1, maxDepth));
                } else {
                    // File Handling
                    const gameExec = platformHandler.isGameExecutable(file, targetStats);
                    if (gameExec) {
                        executables.push({ path: fullPath, type: gameExec.type });
                    }
                }
            } catch (e) { /* ignore */ }
        }
    } catch (e) { /* ignore */ }
    return executables;
}

ipcMain.handle('scan-game-executables', (event, directory) => {
    if (!directory || !fs.existsSync(directory)) return [];

    // Check if path is a file (for non-archive downloads like AppImage)
    const stats = fs.statSync(directory);
    if (stats.isFile()) {
        // Return the file itself as an executable if it's a valid game file
        const filename = path.basename(directory);
        const gameExec = platformHandler.isGameExecutable(filename, stats);
        if (gameExec) {
            return [{ path: directory, type: gameExec.type }];
        }

        // Return empty if file is not an executable. 
        // Do NOT scan parent directory as it might be the library root or contain unrelated games.
        return [];
    }

    return scanDir(directory);
});

ipcMain.handle('launch-game', async (event, { executablePath, useWine, args = [], locale, gameId: providedGameId }) => {
    const globalSettings = loadJsonFile(SETTINGS_FILE);
    const wineProvider = globalSettings.wineProvider || 'internal';

    const allConfigs = loadJsonFile(GAME_CONFIG_FILE);
    // PRIORITY: Use providedGameId first (from library item), fallback to executablePath lookup
    let gameId = providedGameId ? String(providedGameId) : null;
    if (!gameId) {
        gameId = Object.keys(allConfigs).find(key => allConfigs[key].executablePath === executablePath);
    }

    console.log('[launch-game] Starting game:', {
        executablePath,
        useWine,
        gameId,
        providedGameId,
        configKeys: Object.keys(allConfigs)
    });

    if (gameId) {
        allConfigs[gameId] = { ...allConfigs[gameId], lastPlayed: new Date().toISOString() };
        saveJsonFile(GAME_CONFIG_FILE, allConfigs);
        console.log('[launch-game] Updated lastPlayed for gameId:', gameId);
    } else {
        console.warn('[launch-game] No gameId found, playtime will NOT be tracked!');
    }

    // Ensure executable permissions (Linux/AppImage)
    if (platformHandler.ensureExecutable) {
        platformHandler.ensureExecutable(executablePath);
    }

    // Detect engine and append unity locale flags if engine is unity and locale is provided
    let finalArgsList = [...args];
    const gameConfig = gameId ? allConfigs[gameId] : null;
    const gameEngine = gameConfig ? (gameConfig.engine || '') : '';
    if (locale && gameEngine.toLowerCase().includes('unity')) {
        const hasLangArg = finalArgsList.some(arg => arg.startsWith('-language=') || arg === '-language');
        if (!hasLangArg) {
            finalArgsList.push(`-language=${locale}`);
        }
        const hasCustomLocaleArg = finalArgsList.some(arg => arg.startsWith('-customLocale=') || arg === '-customLocale');
        if (!hasCustomLocaleArg) {
            finalArgsList.push(`-customLocale=${locale}`);
        }
    }

    // Prepare launch command via platform handler
    const { command, finalArgs, detached, extraEnv } = platformHandler.prepareLaunch(
        executablePath,
        finalArgsList,
        { useWine, wineProvider, globalSettings }
    );

    const gameDir = path.dirname(executablePath);

    console.log('[launch-game] Spawning:', { command, finalArgs: finalArgs.slice(0, 2), gameDir });

    // Check if game is already running
    if (gameId && runningGames.has(gameId)) {
        console.log('[launch-game] Game already running:', gameId);
        return { success: false, error: 'Game is already running' };
    }

    return new Promise((resolve) => {
        try {
            const outLog = path.join(USER_DATA_DIR, 'game-launch.log');
            const errLog = path.join(USER_DATA_DIR, 'game-error.log');
            const out = fs.openSync(outLog, 'a');
            const err = fs.openSync(errLog, 'a');

            const cleanEnv = { ...process.env };
            delete cleanEnv.ELECTRON_RUN_AS_NODE;
            if (locale) {
                const LOCALE_MAP = {
                    'th': 'th_TH.UTF-8',
                    'en': 'en_US.UTF-8',
                    'ja': 'ja_JP.UTF-8',
                    'zh-cn': 'zh_CN.UTF-8',
                    'zh-tw': 'zh_TW.UTF-8',
                    'zh': 'zh_CN.UTF-8',
                    'ko': 'ko_KR.UTF-8'
                };
                const normalizedLocale = locale.toLowerCase();
                const systemLocale = LOCALE_MAP[normalizedLocale] || locale;
                cleanEnv.LANG = systemLocale;
                cleanEnv.LC_ALL = systemLocale;
            }

            // Auto-detect BepInEx and set Wine DLL override if running via Wine
            if (useWine) {
                const exeDir = path.dirname(executablePath);
                const hasBepInEx = fs.existsSync(path.join(exeDir, 'BepInEx')) && fs.existsSync(path.join(exeDir, 'winhttp.dll'));
                if (hasBepInEx) {
                    const existingOverrides = cleanEnv.WINEDLLOVERRIDES || '';
                    if (existingOverrides) {
                        if (!existingOverrides.includes('winhttp')) {
                            cleanEnv.WINEDLLOVERRIDES = `${existingOverrides};winhttp=n,b`;
                        }
                    } else {
                        cleanEnv.WINEDLLOVERRIDES = 'winhttp=n,b';
                    }
                    console.log('[launch-game] Applied BepInEx WINEDLLOVERRIDES:', cleanEnv.WINEDLLOVERRIDES);
                }
            }

            // [Auto Compatibility] Apply fixes
            const compatEnv = GameCompatibility.getEnv(executablePath, {
                useWine: !!useWine, // Normalize to boolean
                platform: process.platform
            });
            Object.assign(cleanEnv, compatEnv);
            if (extraEnv) Object.assign(cleanEnv, extraEnv);

            const startTime = Date.now();
            const subprocess = spawn(command, finalArgs, {
                cwd: gameDir,
                env: cleanEnv,
                detached,
                stdio: ['ignore', out, err]
            });

            // Track running game
            if (gameId) {
                runningGames.set(gameId, { subprocess, startTime, pid: subprocess.pid });

                // Update Discord status
                try {
                    const library = loadJsonFile(LIBRARY_FILE, []);
                    const gameInfo = library.find(item => String(item.id) === String(gameId));
                    if (gameInfo) {
                        DiscordService.setGameActivity(gameInfo.title, startTime);
                    }
                } catch (e) {
                    console.warn('[Main] Failed to update Discord activity:', e.message);
                }

                // Notify frontend that game started
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('game-started', { gameId, pid: subprocess.pid });
                }
            }

            subprocess.on('error', (spawnErr) => {
                console.error('[launch-game] Spawn error:', spawnErr.message);
                if (gameId) {
                    runningGames.delete(gameId);
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('game-stopped', { gameId, error: spawnErr.message });
                    }
                }
                resolve({ success: false, error: spawnErr.message });
            });

            subprocess.on('close', (code) => {
                const duration = Math.floor((Date.now() - startTime) / 1000);
                console.log('[launch-game] Process closed:', { code, duration, gameId });

                // Reset Discord status to idle
                DiscordService.setIdleActivity();

                // Remove from running games and notify frontend
                if (gameId) {
                    runningGames.delete(gameId);
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('game-stopped', { gameId, duration, code });
                    }

                    const currentConfigs = loadJsonFile(GAME_CONFIG_FILE);
                    const previousPlayTime = currentConfigs[gameId]?.playTime || 0;
                    currentConfigs[gameId] = {
                        ...currentConfigs[gameId],
                        playTime: previousPlayTime + duration
                    };
                    const saved = saveJsonFile(GAME_CONFIG_FILE, currentConfigs);
                    console.log('[launch-game] PlayTime saved:', {
                        gameId,
                        previousPlayTime,
                        duration,
                        newPlayTime: currentConfigs[gameId].playTime,
                        saved
                    });
                }
            });

            subprocess.on('exit', (code, signal) => {
                console.log('[launch-game] Process exit:', { code, signal });
            });

            subprocess.unref();
            setTimeout(() => resolve({ success: true, logsPath: outLog, pid: subprocess.pid }), 500);
        } catch (error) {
            console.error('[launch-game] Error:', error.message);
            if (gameId) runningGames.delete(gameId);
            resolve({ success: false, error: error.message });
        }
    });
});

// --- Stop Running Game ---
ipcMain.handle('stop-game', async (event, gameId) => {
    const gameInfo = runningGames.get(String(gameId));
    if (!gameInfo) {
        return { success: false, error: 'Game not running' };
    }

    try {
        const { subprocess } = gameInfo;
        if (subprocess && !subprocess.killed) {
            // Try graceful kill first
            if (process.platform === 'win32') {
                subprocess.kill();
            } else {
                // On Unix, kill the entire process group if detached
                try {
                    process.kill(-subprocess.pid, 'SIGTERM');
                } catch (e) {
                    subprocess.kill('SIGTERM');
                }
            }
            console.log('[stop-game] Sent SIGTERM to game:', gameId);
            return { success: true };
        }
        return { success: false, error: 'Process already terminated' };
    } catch (err) {
        console.error('[stop-game] Error:', err.message);
        return { success: false, error: err.message };
    }
});

// --- Check if game is running ---
ipcMain.handle('is-game-running', (event, gameId) => {
    return runningGames.has(String(gameId));
});

// --- Game Shortcuts ---
ipcMain.handle('create-game-shortcut', async (event, { gameId, title, iconPath }) => {
    try {
        const shortcutPath = getShortcutPath(gameId, title);
        if (!shortcutPath) {
            return { success: false, error: 'Unsupported platform' };
        }

        const isDev = process.env.NODE_ENV === 'development';
        const launchArg = `--launch-game=${gameId}`;

        // In development: electron binary + app path
        // In production: the packaged app executable
        let execCommand;
        if (isDev) {
            // Development mode: use npm run electron:dev equivalent
            const appPath = path.join(__dirname, '..');
            execCommand = `"${process.execPath}" "${appPath}" ${launchArg}`;
        } else {
            // Production mode: use the packaged app
            execCommand = `"${process.execPath}" ${launchArg}`;
        }

        if (process.platform === 'win32') {
            // Windows: Create .lnk file
            const shortcutDetails = {
                target: process.execPath,
                args: isDev ? `"${path.join(__dirname, '..')}" ${launchArg}` : launchArg,
                icon: iconPath || process.execPath,
                iconIndex: 0,
                description: `Launch ${title} via ChanoX2`
            };
            const success = shell.writeShortcutLink(shortcutPath, shortcutDetails);
            if (!success) {
                return { success: false, error: 'Failed to create shortcut' };
            }
        } else if (process.platform === 'linux') {
            // Linux: Create .desktop file
            // Try to download game cover image as icon, fallback to app icon
            let finalIconPath = getAppIconPath();
            if (iconPath && iconPath.startsWith('http')) {
                const downloadedIcon = await downloadGameIcon(gameId, iconPath);
                if (downloadedIcon) {
                    finalIconPath = downloadedIcon;
                }
            }

            const desktopEntry = `[Desktop Entry]
Type=Application
Name=${title}
Exec=${execCommand}
Icon=${finalIconPath}
Terminal=false
Categories=Game;
Comment=Launch ${title} via ChanoX2
StartupWMClass=ChanoX2
`;
            // Ensure Desktop directory exists
            const desktopDir = path.join(HOME_DIR, 'Desktop');
            if (!fs.existsSync(desktopDir)) {
                fs.mkdirSync(desktopDir, { recursive: true });
            }
            fs.writeFileSync(shortcutPath, desktopEntry);
            fs.chmodSync(shortcutPath, '755');
        } else if (process.platform === 'darwin') {
            // macOS: Create .command script
            const scriptContent = `#!/bin/bash
${execCommand}
`;
            fs.writeFileSync(shortcutPath, scriptContent);
            fs.chmodSync(shortcutPath, '755');
        }

        console.log('Created game shortcut:', shortcutPath);
        return { success: true, path: shortcutPath };
    } catch (err) {
        console.error('Failed to create shortcut:', err);
        return { success: false, error: err.message };
    }
});

ipcMain.handle('delete-game-shortcut', async (event, { gameId, title }) => {
    try {
        const shortcutPath = getShortcutPath(gameId, title);
        if (!shortcutPath) {
            return { success: false, error: 'Unsupported platform' };
        }

        if (fs.existsSync(shortcutPath)) {
            fs.unlinkSync(shortcutPath);
            console.log('Deleted game shortcut:', shortcutPath);
            return { success: true };
        }
        return { success: true }; // Already doesn't exist
    } catch (err) {
        console.error('Failed to delete shortcut:', err);
        return { success: false, error: err.message };
    }
});

ipcMain.handle('has-game-shortcut', async (event, { gameId, title }) => {
    try {
        const shortcutPath = getShortcutPath(gameId, title);
        if (!shortcutPath) return false;
        return fs.existsSync(shortcutPath);
    } catch (err) {
        console.error('Error checking shortcut:', err);
        return false;
    }
});

const { autoUpdater } = require('electron-updater');
const log = require('electron-log');

//
// ================================================================================================
// Auto Updater
//
// This section handles app updates using electron-updater.
// ================================================================================================
//
// Configure logging
autoUpdater.logger = log;
autoUpdater.logger.transports.file.level = 'info';
log.info('App starting...');

// --- State ---
let updaterWindow = null;
let isUpdateInProgress = false;

// --- IPC Handlers for UI interaction ---
ipcMain.on('updater-start-download', () => {
    const globalSettings = loadJsonFile(SETTINGS_FILE);
    const autoDownload = globalSettings.autoUpdateEnabled !== false;
    if (autoDownload) {
        log.info('[Updater] User confirmed download OR auto-download is enabled. Starting download.');
        autoUpdater.downloadUpdate();
    }
});

ipcMain.on('updater-quit-and-install', () => {
    log.info('[Updater] User requested to quit and install.');
    autoUpdater.quitAndInstall();
});

ipcMain.on('updater-skip-update', () => {
    log.info('[Updater] User skipped the update. Launching main application.');
    isUpdateInProgress = false;
    launchMainApp();
});


// --- AutoUpdater Event Listeners ---
autoUpdater.on('checking-for-update', () => {
    log.info('[Updater] Checking for update...');
    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-status', 'Checking for updates...');
        updaterWindow.webContents.send('hide-all-options');
    }
});

autoUpdater.on('update-available', (info) => {
    log.info('[Updater] Update available.', info);
    isUpdateInProgress = true;
    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-status', `New version v${info.version} is available.`);
        const globalSettings = loadJsonFile(SETTINGS_FILE);
        const autoDownload = globalSettings.autoUpdateEnabled !== false;
        if (autoDownload) {
            log.info('[Updater] Auto-download is enabled. Starting download automatically.');
            updaterWindow.webContents.send('show-download-state');
            autoUpdater.downloadUpdate();
        } else {
            log.info('[Updater] Auto-download is disabled. Showing options to user.');
            updaterWindow.webContents.send('show-update-options');
        }
    }
});

autoUpdater.on('update-not-available', (info) => {
    log.info('[Updater] Update not available.');
    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-status', 'App is up to date. Starting ChanoX2...');
    }
    setTimeout(launchMainApp, 1500);
});

autoUpdater.on('error', (err) => {
    log.error('[Updater] Error in auto-updater. ' + err);
    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-status', 'Error checking for updates. Starting ChanoX2...');
    }
    setTimeout(launchMainApp, 2000);
});

autoUpdater.on('download-progress', (progressObj) => {
    let log_message = "Download speed: " + progressObj.bytesPerSecond;
    log_message = log_message + ' - Downloaded ' + progressObj.percent + '%';
    log_message = log_message + ' (' + progressObj.transferred + "/" + progressObj.total + ')';
    log.info(log_message);

    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-progress', Math.round(progressObj.percent));
        updaterWindow.webContents.send('update-status', `Downloading... (${Math.round(progressObj.percent)}%)`);
    }
});

autoUpdater.on('update-downloaded', (info) => {
    log.info('[Updater] Update downloaded.');
    if (updaterWindow && !updaterWindow.isDestroyed()) {
        updaterWindow.webContents.send('update-status', 'Update downloaded. Ready to install.');
        updaterWindow.webContents.send('show-install-options'); // This tells UI to show "Restart Now" button
    }
});

// Background update checks. The launch-time check stays in the splash flow
// (createUpdaterWindow); this only adds the repeat timer. 0 = launch only.
let updateIntervalTimer = null;
function canAutoUpdate() {
    return app.isPackaged && (process.platform === 'win32' || !!process.env.APPIMAGE);
}

function scheduleUpdateChecks() {
    if (updateIntervalTimer) {
        clearInterval(updateIntervalTimer);
        updateIntervalTimer = null;
    }
    const hours = Number(withDefaults(loadJsonFile(SETTINGS_FILE)).updateIntervalHours);
    if (!Number.isFinite(hours) || hours <= 0) return;
    updateIntervalTimer = setInterval(() => {
        if (!canAutoUpdate()) return;
        log.info(`[Updater] Scheduled check (every ${hours}h)`);
        autoUpdater.checkForUpdates().catch((e) => log.error('[Updater] Scheduled check failed:', e));
    }, hours * 3600 * 1000);
}

// This is the replacement for the old custom updater logic
function createUpdaterWindow() {
    if (updaterWindow) return; // Prevent creating multiple windows

    updaterWindow = new BrowserWindow({
        width: 480,
        height: 320,
        frame: false,
        transparent: true,
        resizable: false,
        center: true,
        show: false,
        icon: path.join(__dirname, '../public/icon.png'),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    const isDev = process.env.NODE_ENV === 'development';
    if (isDev) {
        updaterWindow.loadURL('http://localhost:5173/updater.html');
    } else {
        updaterWindow.loadFile(path.join(__dirname, '../dist/updater.html'));
    }

    updaterWindow.once('ready-to-show', () => {
        updaterWindow.show();
        // Check updates only when packaged in a supported distribution (Windows or Linux AppImage)
        const canUpdate = app.isPackaged && (process.platform === 'win32' || !!process.env.APPIMAGE);
        if (canUpdate) {
            setTimeout(() => {
                try {
                    log.info('[Updater] Packaged environment detected. Checking for updates...');
                    autoUpdater.checkForUpdates();
                } catch (e) {
                    log.error('[Updater] Failed to check for updates:', e);
                    setTimeout(launchMainApp, 1000);
                }
            }, 1000);

            // Safety fallback: if updater check hangs or times out without starting download, continue to main app
            setTimeout(() => {
                if (!isUpdateInProgress && !mainWindow) {
                    log.info('[Updater] Update check safety timeout reached. Launching main app.');
                    launchMainApp();
                }
            }, 5000);
        } else {
            setTimeout(() => {
                if (updaterWindow && !updaterWindow.isDestroyed()) {
                    updaterWindow.webContents.send('update-status', 'Starting ChanoX2...');
                }
                setTimeout(launchMainApp, 600);
            }, 400);
        }
    });

    updaterWindow.on('closed', () => {
        updaterWindow = null;
        // If the update wasn't completed, and the main window never opened, quit the app.
        if (!mainWindow && !isUpdateInProgress) {
            app.quit();
        }
    });
}

function launchMainApp() {
    // If an update is in progress, do not launch the main app.
    if (isUpdateInProgress && autoUpdater.autoInstallOnAppQuit) {
        log.info('[Updater] Update is in progress, deferring main app launch.');
        return;
    }

    if (!mainWindow) {
        createWindow();
    }

    if (mainWindow) {
        mainWindow.webContents.once('did-finish-load', () => {
            if (updaterWindow && !updaterWindow.isDestroyed()) {
                log.info('[Main] Main window loaded, closing updater window.');
                updaterWindow.close();
            }
        });
        // Ensure main window is focused if it already exists
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
    }

    // Handle pending deep links or game launches after the main window is ready
    if (pendingGameLaunch || pendingDeepLink) {
        mainWindow.webContents.once('did-finish-load', () => {
            setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    if (pendingGameLaunch) {
                        log.info('Sending pending game launch:', pendingGameLaunch);
                        mainWindow.webContents.send('pending-game-launch', { gameId: pendingGameLaunch });
                        pendingGameLaunch = null;
                    }
                    if (pendingDeepLink) {
                        log.info('Sending pending deep link:', pendingDeepLink);
                        mainWindow.webContents.send('deep-link', { url: pendingDeepLink });
                        pendingDeepLink = null;
                    }
                }
            }, 1500);
        });
    }
}
// ============= Tray =============
let tray = null;
let isQuitting = false;

function settingsNow() {
    return withDefaults(loadJsonFile(SETTINGS_FILE));
}

function showMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
        return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function applyTray() {
    const enabled = settingsNow().closeToTray === true;
    if (!enabled) {
        if (tray) {
            tray.destroy();
            tray = null;
        }
        return;
    }
    if (tray) return;
    tray = new Tray(path.join(__dirname, '../public/icon.png'));
    tray.setToolTip('ChanoX2');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Show ChanoX2', click: showMainWindow },
        { type: 'separator' },
        { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on('click', showMainWindow);
}

// ============= App Lifecycle =============

app.whenReady().then(() => {
    const globalSettings = loadJsonFile(SETTINGS_FILE);
    if (globalSettings.discordRPCEnabled !== false) {
        DiscordService.init();
    }

    scheduleUpdateChecks();
    applyTray();
    createUpdaterWindow();
});

app.on('window-all-closed', () => {
    if (settingsNow().closeToTray) return; // the tray keeps the app running
    DiscordService.shutdown();
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
    isQuitting = true;
    DiscordService.shutdown();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', (event, commandLine) => {
        // Check for --launch-game argument from shortcut
        const gameId = parseLaunchGameArg(commandLine);
        if (gameId && mainWindow && !mainWindow.isDestroyed()) {
            console.log('Second instance game launch:', gameId);
            mainWindow.webContents.send('pending-game-launch', { gameId });
        }

        // Check for protocol URL
        const protocolUrl = parseProtocolUrl(commandLine);
        if (protocolUrl && mainWindow && !mainWindow.isDestroyed()) {
            console.log('Second instance deep link:', protocolUrl);
            mainWindow.webContents.send('deep-link', { url: protocolUrl });
        }

        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });
}
