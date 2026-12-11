import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SETTINGS_DEFAULTS, withDefaults, mergeSettings } = require('../electron/lib/settings.cjs');

test('withDefaults fills every key from an empty or missing file', () => {
  assert.deepEqual(withDefaults({}), SETTINGS_DEFAULTS);
  assert.deepEqual(withDefaults(undefined), SETTINGS_DEFAULTS);
  assert.deepEqual(withDefaults(null), SETTINGS_DEFAULTS);
});

test('withDefaults keeps stored values, including explicit false and empty string', () => {
  const out = withDefaults({ discordRPCEnabled: false, protonPath: '', nsfwFilterLevel: 'high' });
  assert.equal(out.discordRPCEnabled, false);
  assert.equal(out.protonPath, '');
  assert.equal(out.nsfwFilterLevel, 'high');
  assert.equal(out.wineProvider, 'internal', 'untouched keys fall back to default');
});

test('withDefaults keeps unknown keys (forward compatibility)', () => {
  const out = withDefaults({ futureKey: 42 });
  assert.equal(out.futureKey, 42);
});

test('withDefaults rejects garbage stored values instead of throwing', () => {
  assert.deepEqual(withDefaults('nope'), SETTINGS_DEFAULTS);
  assert.deepEqual(withDefaults([1, 2]), SETTINGS_DEFAULTS);
  assert.deepEqual(withDefaults(7), SETTINGS_DEFAULTS);
});

test('mergeSettings never drops a key when the caller sends a partial object', () => {
  const stored = { protonPath: '/opt/proton', discordRPCEnabled: false };
  const out = mergeSettings(stored, { nsfwFilterLevel: 'low' });
  assert.equal(out.nsfwFilterLevel, 'low', 'incoming wins');
  assert.equal(out.protonPath, '/opt/proton', 'stored key survives');
  assert.equal(out.discordRPCEnabled, false, 'stored false survives');
  assert.equal(out.wineProvider, SETTINGS_DEFAULTS.wineProvider, 'missing keys come from defaults');
});

test('mergeSettings tolerates a missing or broken settings file', () => {
  const out = mergeSettings(undefined, { autoUpdateEnabled: false });
  assert.equal(out.autoUpdateEnabled, false);
  assert.equal(out.nsfwFilterEnabled, SETTINGS_DEFAULTS.nsfwFilterEnabled);
});

