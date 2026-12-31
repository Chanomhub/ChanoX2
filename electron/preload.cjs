const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
    // Download control
    cancelDownload: (id) => ipcRenderer.send('cancel-download', id),
    showItemInFolder: (path) => ipcRenderer.send('show-item-in-folder', path),
    openPath: (path) => ipcRenderer.send('open-path', path),
    openExternal: (url) => ipcRenderer.send('open-external', url),
    openNewWindow: (url) => ipcRenderer.send('open-new-window', url),
    extractFile: (filePath, destPath) => ipcRenderer.invoke('extract-file', { filePath, destPath }),
    checkExtractionTools: () => ipcRenderer.invoke('check-extraction-tools'),

    // Authenticated Download
    downloadFile: (url, headers) => ipcRenderer.send('download-file', { url, headers }),
    downloadParts: (urls, headers) => ipcRenderer.send('download-parts', { urls, headers }),

    // Mod Management
    installMod: (url, installPath, filename, headers) => ipcRenderer.invoke('install-mod', { url, installPath, filename, headers }),
    applyPatch: (gamePath, patchPath, modId) => ipcRenderer.invoke('apply-patch', { gamePath, patchPath, modId }),
    rollbackPatch: (gamePath, backupId) => ipcRenderer.invoke('rollback-patch', { gamePath, backupId }),
    readFileContent: (path) => ipcRenderer.invoke('read-file-content', path),
    writeFileContent: (path, content) => ipcRenderer.invoke('write-file-content', { filePath: path, content }),

    // LayerPack
    getLpackMetadata: (filePath, key) => ipcRenderer.invoke('get-lpack-metadata', { filePath, key }),
    checkLpackConflicts: (filePath, destPath, key) => ipcRenderer.invoke('check-lpack-conflicts', { filePath, destPath, key }),
    extractLpack: (filePath, destPath, key, modId, gamePath) => ipcRenderer.invoke('extract-lpack', { filePath, destPath, key, modId, gamePath }),
    readLpackFile: (filePath, key, innerPath) => ipcRenderer.invoke('read-lpack-file', { filePath, key, innerPath }),
    rollbackLpackExtraction: (gamePath, backupId) => ipcRenderer.invoke('rollback-lpack-extraction', { gamePath, backupId }),
    getModBackups: (gamePath, modId) => ipcRenderer.invoke('get-mod-backups', { gamePath, modId }),

    // Storage Management
    selectDownloadDirectory: () => ipcRenderer.invoke('select-download-directory'),
    getDiskSpace: (path) => ipcRenderer.invoke('get-disk-space', path),
    setDownloadDirectory: (path) => ipcRenderer.invoke('set-download-directory', path),
    getDownloadDirectory: () => ipcRenderer.invoke('get-download-directory'),
    selectGameFolder: () => ipcRenderer.invoke('select-game-folder'),
    selectGameArchive: () => ipcRenderer.invoke('select-game-archive'),
    getDirectorySize: (path) => ipcRenderer.invoke('get-directory-size', path),
    getFileSize: (path) => ipcRenderer.invoke('get-file-size', path),

    // Download event listeners - returns cleanup function to prevent duplicate listeners
    onDownloadStarted: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('download-started');
        ipcRenderer.on('download-started', handler);
        return () => ipcRenderer.removeListener('download-started', handler);
    },
    onDownloadProgress: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('download-progress');
        ipcRenderer.on('download-progress', handler);
        return () => ipcRenderer.removeListener('download-progress', handler);
    },
    onDownloadComplete: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('download-complete');
        ipcRenderer.on('download-complete', handler);
        return () => ipcRenderer.removeListener('download-complete', handler);
    },
    onDownloadError: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('download-error');
        ipcRenderer.on('download-error', handler);
        return () => ipcRenderer.removeListener('download-error', handler);
    },

    // Game Launching
    scanGameExecutables: (directory) => ipcRenderer.invoke('scan-game-executables', directory),
    launchGame: (options) => ipcRenderer.invoke('launch-game', options),
    stopGame: (gameId) => ipcRenderer.invoke('stop-game', gameId),
    isGameRunning: (gameId) => ipcRenderer.invoke('is-game-running', gameId),
    getGameConfig: (gameId) => ipcRenderer.invoke('get-game-config', gameId),
    saveGameConfig: (data) => ipcRenderer.invoke('save-game-config', data),

    // Game event listeners
    onGameStarted: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('game-started');
        ipcRenderer.on('game-started', handler);
        return () => ipcRenderer.removeListener('game-started', handler);
    },
    onGameStopped: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('game-stopped');
        ipcRenderer.on('game-stopped', handler);
        return () => ipcRenderer.removeListener('game-stopped', handler);
    },

    // Global Settings
    getGlobalSettings: () => ipcRenderer.invoke('get-global-settings'),
    getSettingsDefaults: () => ipcRenderer.invoke('get-settings-defaults'),
    saveGlobalSettings: (settings) => ipcRenderer.invoke('save-global-settings', settings),

    // Bottles CLI
    listBottles: () => ipcRenderer.invoke('list-bottles'),

    // Downloads Persistence
    getDownloads: () => ipcRenderer.invoke('get-downloads'),
    saveDownloads: (downloads) => ipcRenderer.invoke('save-downloads', downloads),

    // Library Persistence
    getLibrary: () => ipcRenderer.invoke('get-library'),
    saveLibrary: (library) => ipcRenderer.invoke('save-library', library),
    downloadCoverImage: (gameId, coverImageUrl) => ipcRenderer.invoke('download-cover-image', { gameId, coverImageUrl }),
    selectGameBackground: () => ipcRenderer.invoke('select-game-background'),
    saveGameBackground: (gameId, sourcePath) => ipcRenderer.invoke('save-game-background', { gameId, sourcePath }),
    downloadGameBackground: (gameId, imageUrl) => ipcRenderer.invoke('download-game-background', { gameId, imageUrl }),
    removeGameBackground: (gameId) => ipcRenderer.invoke('remove-game-background', { gameId }),

    // File Management
    moveArchiveToStorage: (sourcePath, filename) => ipcRenderer.invoke('move-archive-to-storage', { sourcePath, filename }),
    deletePath: (path) => ipcRenderer.invoke('delete-path', path),
    fileExists: (filePath) => ipcRenderer.invoke('file-exists', filePath),
    readDirectory: (dirPath) => ipcRenderer.invoke('read-directory', dirPath),

    // Auth Persistence
    getAuthData: (key) => ipcRenderer.invoke('get-auth-data', key),
    saveAuthData: (key, value) => ipcRenderer.invoke('save-auth-data', { key, value }),
    removeAuthData: (key) => ipcRenderer.invoke('remove-auth-data', key),

    // Window controls
    minimizeWindow: () => ipcRenderer.send('window-minimize'),
    maximizeWindow: () => ipcRenderer.send('window-maximize'),
    closeWindow: () => ipcRenderer.send('window-close'),

    // OAuth callback listener - returns cleanup function to prevent duplicate listeners
    onOAuthCallback: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('oauth-callback');
        ipcRenderer.on('oauth-callback', handler);
        return () => ipcRenderer.removeListener('oauth-callback', handler);
    },

    // OAuth server control
    startOAuthServer: (options) => ipcRenderer.invoke('start-oauth-server', options),
    stopOAuthServer: () => ipcRenderer.invoke('stop-oauth-server'),

    // Game Shortcuts
    createGameShortcut: (gameId, title, iconPath) =>
        ipcRenderer.invoke('create-game-shortcut', { gameId, title, iconPath }),
    deleteGameShortcut: (gameId, title) =>
        ipcRenderer.invoke('delete-game-shortcut', { gameId, title }),
    hasGameShortcut: (gameId, title) =>
        ipcRenderer.invoke('has-game-shortcut', { gameId, title }),

    // Pending game launch listener (from shortcuts/second instance)
    onPendingGameLaunch: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('pending-game-launch');
        ipcRenderer.on('pending-game-launch', handler);
        return () => ipcRenderer.removeListener('pending-game-launch', handler);
    },

    // Deep link listener (chanox2:// protocol)
    onDeepLink: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('deep-link');
        ipcRenderer.on('deep-link', handler);
        return () => ipcRenderer.removeListener('deep-link', handler);
    },

    // Winetricks
    checkWinetricksInstalled: () => ipcRenderer.invoke('check-winetricks-installed'),
    getWinetricksPackages: () => ipcRenderer.invoke('get-winetricks-packages'),
    installWinetricksPackage: (packageId, winePrefix) =>
        ipcRenderer.invoke('install-winetricks-package', { packageId, winePrefix }),
    cancelWinetricksInstall: () => ipcRenderer.invoke('cancel-winetricks-install'),
    onWinetricksProgress: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('winetricks-progress');
        ipcRenderer.on('winetricks-progress', handler);
        return () => ipcRenderer.removeListener('winetricks-progress', handler);
    },

    // Lingo Translate CLI Integration
    checkLingoCli: () => ipcRenderer.invoke('check-lingo-cli'),
    downloadAndInstallLingo: () => ipcRenderer.invoke('download-and-install-lingo'),
    openLingoCli: (projectPath, engine, options) =>
        ipcRenderer.invoke('open-lingo-cli', { projectPath, engine, ...(options || {}) }),
    onLingoDownloadProgress: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('lingo-download-progress');
        ipcRenderer.on('lingo-download-progress', handler);
        return () => ipcRenderer.removeListener('lingo-download-progress', handler);
    },
    onLingoOutput: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('lingo-output');
        ipcRenderer.on('lingo-output', handler);
        return () => ipcRenderer.removeListener('lingo-output', handler);
    },

    // Backward-compat NST aliases
    checkNstCli: () => ipcRenderer.invoke('check-lingo-cli'),
    downloadAndInstallNst: () => ipcRenderer.invoke('download-and-install-lingo'),
    openNstCli: (projectPath, engine, options) =>
        ipcRenderer.invoke('open-lingo-cli', { projectPath, engine, ...(options || {}) }),
    onNstDownloadProgress: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('lingo-download-progress');
        ipcRenderer.on('lingo-download-progress', handler);
        return () => ipcRenderer.removeListener('lingo-download-progress', handler);
    },
    onNstOutput: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('lingo-output');
        ipcRenderer.on('lingo-output', handler);
        return () => ipcRenderer.removeListener('lingo-output', handler);
    },

    // Lingo / NST LLM Settings
    lingoGetConfig: () => ipcRenderer.invoke('lingo-get-config'),
    lingoSetLlmSettings: (settings) => ipcRenderer.invoke('lingo-set-llm-settings', settings),
    lingoSetPluginSetting: (args) => ipcRenderer.invoke('lingo-set-plugin-setting', args),
    nstGetConfig: () => ipcRenderer.invoke('lingo-get-config'),
    nstSetLlmSettings: (settings) => ipcRenderer.invoke('lingo-set-llm-settings', settings),
    nstSetPluginSetting: (args) => ipcRenderer.invoke('lingo-set-plugin-setting', args),

    // Auto-Translator
    checkAutoTranslator: (executablePath) =>
        ipcRenderer.invoke('check-auto-translator', { executablePath }),
    installAutoTranslator: (executablePath, targetLanguage, font) =>
        ipcRenderer.invoke('install-auto-translator', { executablePath, targetLanguage, font }),
    uninstallAutoTranslator: (executablePath) =>
        ipcRenderer.invoke('uninstall-auto-translator', { executablePath }),
        
    // Proton detection
    findInstalledProtons: () => ipcRenderer.invoke('find-installed-protons'),
    getProtonGeReleases: () => ipcRenderer.invoke('get-proton-ge-releases'),
    downloadAndInstallProtonGe: (tagName, downloadUrl) =>
        ipcRenderer.invoke('download-and-install-proton-ge', { tagName, downloadUrl }),
    cancelProtonDownload: () => ipcRenderer.invoke('cancel-proton-download'),
    onProtonDownloadProgress: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.removeAllListeners('proton-download-progress');
        ipcRenderer.on('proton-download-progress', handler);
        return () => ipcRenderer.removeListener('proton-download-progress', handler);
    },
});
