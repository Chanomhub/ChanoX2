import { useEffect, useRef, useState } from 'react';

export type GlobalSettings = Record<string, unknown>;

/**
 * Reads userData/settings.json once on mount, then writes single-key patches.
 * save-global-settings merges the patch over the file on disk, so a patch can
 * never drop another section's keys (and there is no read-modify-write race).
 */
export function useGlobalSettings() {
    const stored = useRef<GlobalSettings>({});
    const [settings, setSettings] = useState<GlobalSettings>({});

    useEffect(() => {
        window.electronAPI?.getGlobalSettings().then((loaded) => {
            stored.current = loaded ?? {};
            setSettings(stored.current);
        });
    }, []);

    const update = async (patch: GlobalSettings) => {
        stored.current = { ...stored.current, ...patch };
        setSettings(stored.current);
        await window.electronAPI?.saveGlobalSettings(patch);
    };

    return { settings, update };
}
