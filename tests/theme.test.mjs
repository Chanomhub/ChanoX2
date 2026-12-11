import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAppearance, THEMES, ACCENTS, SCALES } from '../src/lib/theme.ts';

test('resolveAppearance falls back to warm dark defaults', () => {
  const d = resolveAppearance(undefined);
  assert.deepEqual(d, { theme: 'dark', accent: 'amber', accentHue: 38, scale: 100, animations: true });
  assert.deepEqual(resolveAppearance({}), d);
});

test('resolveAppearance passes valid stored values through', () => {
  const out = resolveAppearance({ appearanceTheme: 'black', accentColor: 'blue', interfaceScale: 125, animationsEnabled: false });
  assert.deepEqual(out, { theme: 'black', accent: 'blue', accentHue: 217, scale: 125, animations: false });
});

test('resolveAppearance rejects unknown theme, accent and scale', () => {
  const out = resolveAppearance({ appearanceTheme: 'light', accentColor: 'chartreuse', interfaceScale: 400 });
  assert.equal(out.theme, 'dark');
  assert.equal(out.accent, 'amber');
  assert.equal(out.scale, 100);
});

test('interfaceScale stored as a string is still honoured', () => {
  assert.equal(resolveAppearance({ interfaceScale: '110' }).scale, 110);
});

test('every offered accent maps to a distinct hue and every scale is usable', () => {
  assert.equal(ACCENTS.length, 8);
  assert.equal(new Set(ACCENTS.map((a) => a.hue)).size, 8);
  for (const accent of ACCENTS) {
    assert.equal(resolveAppearance({ accentColor: accent.id }).accentHue, accent.hue);
  }
  for (const scale of SCALES) {
    assert.equal(resolveAppearance({ interfaceScale: scale }).scale, scale);
  }
  assert.deepEqual(THEMES, ['dark', 'black']);
});
