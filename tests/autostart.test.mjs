import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { autostartFile, desktopEntry } = require('../electron/lib/autostart.cjs');

test('autostartFile lives under ~/.config/autostart', () => {
  assert.equal(autostartFile('/home/jop'), '/home/jop/.config/autostart/chanox2.desktop');
});

test('desktopEntry produces a valid XDG autostart entry', () => {
  const entry = desktopEntry('/opt/chanox2/chanox2');
  const lines = entry.trimEnd().split('\n');
  assert.equal(lines[0], '[Desktop Entry]');
  assert.ok(lines.includes('Type=Application'));
  assert.ok(lines.includes('Exec=/opt/chanox2/chanox2'));
  assert.ok(lines.includes('Terminal=false'));
  assert.ok(entry.endsWith('\n'), 'entries need a trailing newline');
});

test('desktopEntry quotes an exec path containing spaces', () => {
  assert.ok(desktopEntry('/home/jop/My Apps/chanox2').includes('Exec="/home/jop/My Apps/chanox2"'));
  assert.ok(!desktopEntry('/opt/chanox2').includes('"'), 'no quotes when not needed');
});
