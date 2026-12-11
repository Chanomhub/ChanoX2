// Settings defaults and merge rules for userData/settings.json.
// Pure helpers only (no electron imports) so tests/*.test.mjs can require them.
//
// ponytail: flat map, no schema/versioning. Add a version field only when a
// default has to change for existing users (then migrate in withDefaults).

const SETTINGS_DEFAULTS = {
    // interface
    startAtLogin: false,
    closeToTray: false,
    openOnStartup: '/',
    updateIntervalHours: 0, // 0 = only the check on launch
    desktopNotificationsEnabled: true,
    appearanceTheme: 'dark',
    accentColor: 'amber',
    interfaceScale: 100,
    animationsEnabled: true,
    discordRPCEnabled: true,
    autoUpdateEnabled: true,
    autoRedirectToDownloads: true,
    keepArchiveAfterExtraction: false,
    // nsfw filter
    nsfwFilterEnabled: false,
    nsfwFilterLevel: 'medium',
    // linux launch (wineProvider: internal | bottles | custom | proton)
    wineProvider: 'internal',
    externalWineCommand: '',
    protonPath: '',
    protonPrefixPath: '',
    // lingo integration paths
    lingoExecutablePath: '',
    nstExecutablePath: '',
    lingoDesktopPath: '',
};

const NON_OBJECT = (value) => !value || typeof value !== 'object' || Array.isArray(value);

// Stored values win over defaults; unknown keys are kept as-is.
function withDefaults(raw) {
    if (NON_OBJECT(raw)) return { ...SETTINGS_DEFAULTS };
    return { ...SETTINGS_DEFAULTS, ...raw };
}

// Save path: never lose a key because the caller sent a partial object.
function mergeSettings(stored, incoming) {
    return withDefaults({ ...(NON_OBJECT(stored) ? {} : stored), ...(NON_OBJECT(incoming) ? {} : incoming) });
}

module.exports = { SETTINGS_DEFAULTS, withDefaults, mergeSettings };
