// Appearance settings: theme, accent hue, interface scale, animations.
// resolveAppearance() is pure (unit tested); applyAppearance() touches the DOM.

export type ThemeName = 'dark' | 'black';
export type AccentName = 'amber' | 'orange' | 'red' | 'pink' | 'purple' | 'blue' | 'teal' | 'green';

export const THEMES: ThemeName[] = ['dark', 'black'];

export const ACCENTS: { id: AccentName; hue: number }[] = [
    { id: 'amber', hue: 38 },
    { id: 'orange', hue: 24 },
    { id: 'red', hue: 0 },
    { id: 'pink', hue: 330 },
    { id: 'purple', hue: 268 },
    { id: 'blue', hue: 217 },
    { id: 'teal', hue: 174 },
    { id: 'green', hue: 142 },
];

export const SCALES = [100, 110, 125];

export interface Appearance {
    theme: ThemeName;
    accent: AccentName;
    accentHue: number;
    scale: number;
    animations: boolean;
}

// Stored values are user-editable JSON, so every field is validated and falls back.
// ponytail: no light theme yet - zinc-* classes are hardcoded in ~200 places and
// would need a token sweep first.
export function resolveAppearance(raw: Record<string, unknown> | undefined | null): Appearance {
    const src = raw && typeof raw === 'object' ? raw : {};
    const theme = THEMES.includes(src.appearanceTheme as ThemeName) ? (src.appearanceTheme as ThemeName) : 'dark';
    const accentEntry = ACCENTS.find((a) => a.id === src.accentColor) ?? ACCENTS[0];
    const rawScale = Number(src.interfaceScale);
    const scale = SCALES.includes(rawScale) ? rawScale : 100;
    const animations = src.animationsEnabled !== false;
    return { theme, accent: accentEntry.id, accentHue: accentEntry.hue, scale, animations };
}

export function applyAppearance(a: Appearance): void {
    const root = document.documentElement;
    root.dataset.theme = a.theme;
    root.dataset.anim = a.animations ? 'on' : 'off';
    root.style.setProperty('--accent-h', String(a.accentHue));
    root.style.fontSize = `${a.scale}%`;
}
