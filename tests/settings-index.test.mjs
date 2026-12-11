import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_INDEX, searchSettings, changedSettings } from '../src/lib/settingsIndex.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SETTINGS_DEFAULTS } = require('../electron/lib/settings.cjs');

const t = (key) => ({ 'settings.appearance.theme': 'ธีม' })[key] || '';

test('every indexed key is a real settings default and is listed once', () => {
  const keys = SETTINGS_INDEX.map((entry) => entry.key);
  assert.equal(new Set(keys).size, keys.length, 'duplicate key in the index');
  for (const key of keys) {
    assert.ok(key in SETTINGS_DEFAULTS, `${key} is not a settings.json default`);
  }
});

test('search matches the key and the English label, case-insensitively', () => {
  assert.deepEqual(searchSettings('TRAY', t).map((h) => h.key), ['closeToTray']);
  assert.deepEqual(searchSettings('interfaceScal', t).map((h) => h.key), ['interfaceScale']);
});

test('search matches the localised label', () => {
  assert.deepEqual(searchSettings('ธีม', t).map((h) => h.key), ['appearanceTheme']);
});

test('blank or unknown query returns no hits', () => {
  assert.deepEqual(searchSettings('   ', t), []);
  assert.deepEqual(searchSettings('nonexistent setting', t), []);
});

test('changedSettings reports only values that differ from the defaults', () => {
  const settings = { ...SETTINGS_DEFAULTS, appearanceTheme: 'black', interfaceScale: 125, animationsEnabled: 'false' };
  const changed = changedSettings(settings, SETTINGS_DEFAULTS, t).map((h) => h.key).sort();
  assert.deepEqual(changed, ['animationsEnabled', 'appearanceTheme', 'interfaceScale']);
  // A stored string that matches the default numerically is not a change.
  assert.deepEqual(changedSettings({ ...SETTINGS_DEFAULTS, interfaceScale: '100' }, SETTINGS_DEFAULTS, t), []);
});
