// Settings search index + "only ones I changed" support.
// ponytail: covers the settings.json-backed rows only - the zustand store keys
// (nsfw filter, discord RPC, auto redirect) still have two writers and are not
// indexed until that duplication is removed.
import type { SettingsSection } from '@/stores/settingsStore';

export interface SettingEntry {
    key: string;
    section: SettingsSection;
    /** English label used for the result row and for search matching. */
    label: string;
    /** Locale key, when the row renders through t(). */
    labelKey?: string;
}

export const SETTINGS_INDEX: SettingEntry[] = [
    { key: 'appearanceTheme', section: 'appearance', label: 'Theme', labelKey: 'settings.appearance.theme' },
    { key: 'accentColor', section: 'appearance', label: 'Accent colour', labelKey: 'settings.appearance.accent' },
    { key: 'interfaceScale', section: 'appearance', label: 'Interface size', labelKey: 'settings.appearance.scale' },
    { key: 'animationsEnabled', section: 'appearance', label: 'Animations', labelKey: 'settings.appearance.animations' },
    { key: 'startAtLogin', section: 'general', label: 'Start at login', labelKey: 'settings.startup.start_at_login' },
    { key: 'closeToTray', section: 'general', label: 'Keep running in the tray', labelKey: 'settings.startup.close_to_tray' },
    { key: 'openOnStartup', section: 'general', label: 'Open the app on', labelKey: 'settings.startup.open_on' },
    { key: 'updateIntervalHours', section: 'general', label: 'Check for updates', labelKey: 'settings.startup.update_check' },
    { key: 'desktopNotificationsEnabled', section: 'notifications', label: 'Desktop notifications', labelKey: 'settings.notifications.desktop_show' },
];

export interface SearchHit extends SettingEntry {
    /** Localised label when the row has a locale key. */
    display: string;
}

/** Case-insensitive match on the English label, the locale label and the key. */
export function searchSettings(
    query: string,
    translate: (key: string) => string,
    entries: SettingEntry[] = SETTINGS_INDEX
): SearchHit[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return entries
        .map((entry) => ({
            ...entry,
            display: entry.labelKey ? translate(entry.labelKey) || entry.label : entry.label,
        }))
        .filter((hit) =>
            [hit.label, hit.display, hit.key].some((field) => field.toLowerCase().includes(needle))
        );
}

/** Entries whose stored value differs from the shipped default. */
export function changedSettings(
    settings: Record<string, unknown>,
    defaults: Record<string, unknown>,
    translate: (key: string) => string,
    entries: SettingEntry[] = SETTINGS_INDEX
): SearchHit[] {
    return entries
        .filter((entry) => String(settings[entry.key]) !== String(defaults[entry.key]))
        .map((entry) => ({
            ...entry,
            display: entry.labelKey ? translate(entry.labelKey) || entry.label : entry.label,
        }));
}
