// TypeScript type definitions for Electron API exposed via preload
export interface DownloadStartedData {
    id: number;
    filename: string;
    totalBytes: number;
}

export interface DownloadProgressData {
    id: number;
    receivedBytes: number;
    totalBytes: number;
    speed: number;
}

export interface DownloadCompleteData {
    id: number;
    path: string;
    filename: string;
}

export interface DownloadErrorData {
    id: number;
    error: string;
}

export interface DiskSpaceInfo {
    free: number;
    total: number;
    available: number;
}

export interface GameExecutable {
    path: string;
    type: 'windows-exe' | 'mac-app' | 'native-binary';
}

export interface LaunchGameOptions {
    executablePath: string;
    useWine?: boolean;
    args?: string[];
    locale?: string;
    gameId?: string; // For playtime tracking
}

export interface LaunchGameResult {
    success: boolean;
    error?: string;
    logsPath?: string;
}

export interface GameConfig {
    executablePath?: string;
    lastPlayed?: string;
    playTime?: number;
    [key: string]: unknown;
}

export interface GlobalSettings {
    wineProvider?: 'internal' | 'bottles' | 'custom' | 'proton';
    externalWineCommand?: string;
    protonPath?: string;
    protonPrefixPath?: string;
    [key: string]: unknown;
}

export interface OAuthCallbackData {
    accessToken: string;
    refreshToken: string;
}

export interface WinetricksPackage {
    id: string;
    name: string;
    category: 'dlls' | 'fonts' | 'settings' | 'apps';
    description: string;
    installed?: boolean;
}

export interface WinetricksInstallResult {
    success: boolean;
    package: string;
    error?: string;
}

export interface WinetricksProgressData {
    output: string;
    packageId: string;
    isError?: boolean;
}

export interface DirectoryEntry {
    name: string;
    path: string;
    isDirectory: boolean;
    size: number;
}

export interface ReadDirectoryResult {
    success: boolean;
    entries: DirectoryEntry[];
    error?: string;
}

export interface ElectronAPI {
    // Download control
    cancelDownload: (id: number) => void;
    showItemInFolder: (path: string) => void;
    openPath: (path: string) => void;
    openExternal: (url: string) => void;
    openNewWindow: (url: string) => void;
    extractFile: (filePath: string, destPath: string) => Promise<{ success: boolean; actualPath?: string }>;

    // Authenticated Download
    downloadFile: (url: string, headers?: Record<string, string>) => void;
    downloadParts: (urls: string[], headers?: Record<string, string>) => void;

    // Mod Management
    installMod: (url: string, installPath: string, filename: string, headers?: Record<string, string>) => Promise<{ success: boolean; path?: string }>;
    applyPatch: (gamePath: string, patchPath: string, modId: number) => Promise<{ success: boolean; backupId?: string; totalPatchedEntries?: number; filesModified?: number; fontInjected?: boolean; error?: string }>;
    rollbackPatch: (gamePath: string, backupId: string) => Promise<{ success: boolean; error?: string }>;
    readFileContent: (path: string) => Promise<string | null>;
    writeFileContent: (path: string, content: string) => Promise<boolean>;

    // LayerPack
    getLpackMetadata: (filePath: string, key?: string) => Promise<{ success: boolean; name?: string; author?: string | null; files?: string[]; error?: string }>;
    checkLpackConflicts: (filePath: string, destPath: string, key?: string) => Promise<{ success: boolean; conflicts?: string[]; newFiles?: string[]; structureWarning?: boolean; mismatchedDirs?: string[]; suggestedPath?: string | null; error?: string }>;
    extractLpack: (filePath: string, destPath: string, key?: string, modId?: number, gamePath?: string) => Promise<{ success: boolean; backupId?: string | null; error?: string }>;
    readLpackFile: (filePath: string, key: string, innerPath: string) => Promise<{ success: boolean; content?: Uint8Array; error?: string }>;
    rollbackLpackExtraction: (gamePath: string, backupId: string) => Promise<{ success: boolean; error?: string }>;
    getModBackups: (gamePath: string, modId: number) => Promise<{ success: boolean; backups?: { id: string; timestamp: number; fileCount: number; files?: string[] }[]; error?: string }>;

    // Storage Management
    selectDownloadDirectory: () => Promise<string | null>;
    getDiskSpace: (path: string) => Promise<DiskSpaceInfo | null>;
    setDownloadDirectory: (path: string) => Promise<boolean>;
    getDownloadDirectory: () => Promise<string>;
    selectGameFolder: () => Promise<string | null>;
    selectGameArchive: () => Promise<string | null>;
    getDirectorySize: (path: string) => Promise<number>;
    getFileSize: (path: string) => Promise<number>;

    // Download event listeners - return cleanup function
    onDownloadStarted: (callback: (data: DownloadStartedData) => void) => (() => void) | void;
    onDownloadProgress: (callback: (data: DownloadProgressData) => void) => (() => void) | void;
    onDownloadComplete: (callback: (data: DownloadCompleteData) => void) => (() => void) | void;
    onDownloadError: (callback: (data: DownloadErrorData) => void) => (() => void) | void;

    // Game Launching
    scanGameExecutables: (directory: string) => Promise<GameExecutable[]>;
    launchGame: (options: LaunchGameOptions) => Promise<LaunchGameResult>;
    stopGame: (gameId: string) => Promise<{ success: boolean; error?: string }>;
    isGameRunning: (gameId: string) => Promise<boolean>;
    getGameConfig: (gameId: string) => Promise<GameConfig | null>;
    saveGameConfig: (data: { gameId: string; config: GameConfig }) => Promise<boolean>;

    // Game event listeners
    onGameStarted: (callback: (data: { gameId: string; pid: number }) => void) => (() => void) | void;
    onGameStopped: (callback: (data: { gameId: string; duration?: number; code?: number; error?: string }) => void) => (() => void) | void;

    // Global Settings
    getGlobalSettings: () => Promise<GlobalSettings>;
    getSettingsDefaults: () => Promise<GlobalSettings>;
    saveGlobalSettings: (settings: GlobalSettings) => Promise<boolean>;

    // Bottles CLI
    listBottles: () => Promise<{ success: boolean; bottles: string[]; error?: string }>;

    // Downloads Persistence
    getDownloads: () => Promise<unknown[]>;
    saveDownloads: (downloads: unknown[]) => Promise<boolean>;

    // Library Persistence
    getLibrary: () => Promise<unknown[]>;
    saveLibrary: (library: unknown[]) => Promise<boolean>;
    downloadCoverImage: (gameId: number | string, coverImageUrl: string) => Promise<{ success: boolean; localPath?: string }>;
    selectGameBackground: () => Promise<string | null>;
    saveGameBackground: (gameId: number | string, sourcePath: string) => Promise<{ success: boolean; localPath?: string; error?: string }>;
    downloadGameBackground: (gameId: number | string, imageUrl: string) => Promise<{ success: boolean; localPath?: string; error?: string }>;
    removeGameBackground: (gameId: number | string) => Promise<{ success: boolean; error?: string }>;

    // File Management
    moveArchiveToStorage: (sourcePath: string, filename: string) => Promise<{ success: boolean; newPath?: string; error?: string }>;
    deletePath: (path: string) => Promise<{ success: boolean; error?: string }>;
    fileExists: (filePath: string) => Promise<boolean>;
    readDirectory: (dirPath: string) => Promise<ReadDirectoryResult>;

    // Auth Persistence
    getAuthData: (key: string) => Promise<string | null>;
    saveAuthData: (key: string, value: string) => Promise<boolean>;
    removeAuthData: (key: string) => Promise<boolean>;

    // Window controls
    minimizeWindow: () => void;
    maximizeWindow: () => void;
    closeWindow: () => void;

    // OAuth
    onOAuthCallback: (callback: (data: OAuthCallbackData) => void) => (() => void) | void;
    startOAuthServer: (options?: { apiBaseUrl?: string }) => Promise<{ port: number }>;
    stopOAuthServer: () => Promise<boolean>;

    // Game Shortcuts
    createGameShortcut: (gameId: string, title: string, iconPath?: string) => Promise<{ success: boolean; path?: string; error?: string }>;
    deleteGameShortcut: (gameId: string, title: string) => Promise<{ success: boolean; error?: string }>;
    hasGameShortcut: (gameId: string, title: string) => Promise<boolean>;

    // Pending game launch (from shortcuts/second instance)
    onPendingGameLaunch: (callback: (data: { gameId: string }) => void) => (() => void) | void;

    // Winetricks
    checkWinetricksInstalled: () => Promise<{ installed: boolean; version?: string }>;
    getWinetricksPackages: () => Promise<WinetricksPackage[]>;
    installWinetricksPackage: (packageId: string, winePrefix?: string) => Promise<WinetricksInstallResult>;
    cancelWinetricksInstall: () => Promise<{ success: boolean; error?: string }>;
    onWinetricksProgress: (callback: (data: WinetricksProgressData) => void) => (() => void) | void;

    // Lingo Translate CLI Integration
    checkLingoCli: () => Promise<{ installed: boolean; path?: string; version?: string }>;
    downloadAndInstallLingo: () => Promise<{ success: boolean; path?: string; version?: string; error?: string }>;
    openLingoCli: (projectPath: string, engine: string, options?: { outputPath?: string; nstExecutablePath?: string; lingoExecutablePath?: string; title?: string; coverImage?: string; action?: string }) => Promise<{ success: boolean; error?: string; logs?: string; notInstalled?: boolean }>;
    onLingoDownloadProgress: (callback: (data: { status: string; percent: number }) => void) => (() => void) | void;
    onLingoOutput: (callback: (text: string) => void) => (() => void) | void;

    // Backward-compat NST CLI Aliases
    checkNstCli: () => Promise<{ installed: boolean; path?: string; version?: string }>;
    downloadAndInstallNst: () => Promise<{ success: boolean; path?: string; version?: string; error?: string }>;
    openNstCli: (projectPath: string, engine: string, options?: { outputPath?: string; nstExecutablePath?: string; lingoExecutablePath?: string; title?: string; coverImage?: string; action?: string }) => Promise<{ success: boolean; error?: string; logs?: string; notInstalled?: boolean }>;
    onNstDownloadProgress: (callback: (data: { status: string; percent: number }) => void) => (() => void) | void;
    onNstOutput: (callback: (text: string) => void) => (() => void) | void;

    // Lingo / NST LLM Settings
    lingoGetConfig: () => Promise<{ success: boolean; general?: Record<string, string>; exists?: boolean }>;
    lingoSetLlmSettings: (settings: { provider?: string; apiKey?: string; baseUrl?: string; model?: string }) => Promise<{ success: boolean; error?: string }>;
    lingoSetPluginSetting: (args: { pluginFile: string; key: string; value?: string }) => Promise<{ success: boolean; error?: string }>;
    nstGetConfig: () => Promise<{ success: boolean; general?: Record<string, string>; exists?: boolean }>;
    nstSetLlmSettings: (settings: { provider?: string; apiKey?: string; baseUrl?: string; model?: string }) => Promise<{ success: boolean; error?: string }>;
    nstSetPluginSetting: (args: { pluginFile: string; key: string; value?: string }) => Promise<{ success: boolean; error?: string }>;

    // Auto-Translator
    checkAutoTranslator: (executablePath: string) => Promise<{ installed: boolean }>;
    installAutoTranslator: (executablePath: string, targetLanguage: string, font?: any) => Promise<{ success: boolean; error?: string }>;
    uninstallAutoTranslator: (executablePath: string) => Promise<{ success: boolean; error?: string }>;

    // Deep Links
    onDeepLink?: (callback: (data: { url: string }) => void) => (() => void) | void;

    // Proton Detection
    findInstalledProtons: () => Promise<{ name: string; path: string }[]>;
    getProtonGeReleases: () => Promise<ProtonGeRelease[]>;
    downloadAndInstallProtonGe: (tagName: string, downloadUrl: string) => Promise<{ success: boolean; path?: string; error?: string }>;
    cancelProtonDownload: () => Promise<{ success: boolean; error?: string }>;
    onProtonDownloadProgress: (callback: (data: ProtonDownloadProgressData) => void) => (() => void) | void;
}

export interface ProtonGeRelease {
    tagName: string;
    name: string;
    publishedAt: string;
    tarUrl: string;
    size: number;
}

export interface ProtonDownloadProgressData {
    version: string;
    percent: number;
    downloadedBytes: number;
    totalBytes: number;
    status?: 'downloading' | 'extracting';
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}

export { };
