import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdbDriver } from '../src/drivers.ts';

const fake = fileURLToPath(new URL('./fixtures/fake-adb.mjs', import.meta.url));
const h = { id: 'Q01', name: 'Casque 01', address: '192.168.50.101:5555', groups: [], lockedApp: null };

test('pilote ADB : relevé complet via la sonde', { skip: process.platform === 'win32' }, async () => {
  const d = new AdbDriver(fake);
  const r = await d.probe(h);
  assert.deepEqual(r, {
    online: true, battery: 64, charging: false, batteryTempC: 33.5, maxTempC: 39, wifiRssi: -61, wifiSsid: 'REGIE-XR',
    foregroundApp: 'com.studio.forest', worn: null, model: 'Quest 3', error: null,
  });
  assert.deepEqual(await d.listPackages(h), ['com.festival.player360', 'com.studio.forest']);
});

test('pilote ADB : casque injoignable', { skip: process.platform === 'win32' }, async () => {
  const r = await new AdbDriver(fake).probe({ ...h, address: '192.168.50.199:5555' });
  assert.equal(r.online, false);
  assert.match(r.error ?? '', /not found/);
});

test('pilote ADB : lancement par activité résolue et installation', { skip: process.platform === 'win32' }, async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'adb-')), 'calls.log');
  process.env.FAKE_ADB_LOG = log;
  const d = new AdbDriver(fake);
  await d.launch(h, 'com.studio.forest');
  await d.install(h, '/tmp/x.apk');
  await assert.rejects(d.launch(h, 'com.x;reboot'), /invalide/);
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
  assert.ok(calls.some((c) => c.join(' ') === '-s 192.168.50.101:5555 shell am start -n com.studio.forest/com.unity3d.player.UnityPlayerActivity'));
  assert.ok(calls.some((c) => c.join(' ') === '-s 192.168.50.101:5555 install -r -g /tmp/x.apk'));
  delete process.env.FAKE_ADB_LOG;
});
