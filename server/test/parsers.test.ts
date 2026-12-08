import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROBE_SCRIPT,
  splitSections,
  parseBattery,
  parseWifi,
  parseForeground,
  parseThermal,
  parseWorn,
  parsePackages,
  parseResolvedActivity,
  parseDevices,
  parseWlanIp,
  isSafePackage,
} from '../src/parsers.ts';

const BATTERY = `Current Battery Service state:
  AC powered: false
  USB powered: true
  Wireless powered: false
  Max charging current: 500000
  status: 2
  health: 2
  present: true
  level: 76
  scale: 100
  voltage: 4123
  temperature: 312
  technology: Li-ion`;

test('batterie : niveau, charge, température', () => {
  assert.deepEqual(parseBattery(BATTERY), { level: 76, charging: true, tempC: 31.2 });
  assert.deepEqual(parseBattery(BATTERY.replace('status: 2', 'status: 3')), { level: 76, charging: false, tempC: 31.2 });
  assert.deepEqual(parseBattery(undefined), { level: null, charging: null, tempC: null });
});

test('Wi-Fi : RSSI et SSID', () => {
  const txt = `mWifiInfo SSID: "REGIE-XR", BSSID: aa:bb:cc:dd:ee:ff, MAC: 02:00:00:00:00:00, Supplicant state: COMPLETED, Wi-Fi standard: 11ax, RSSI: -58, Link speed: 1200Mbps, Frequency: 5180MHz`;
  assert.deepEqual(parseWifi(txt), { rssi: -58, ssid: 'REGIE-XR' });
  assert.deepEqual(parseWifi('mWifiInfo SSID: <unknown ssid>, RSSI: -127,'), { rssi: null, ssid: '<unknown ssid>' });
});

test('app au premier plan', () => {
  assert.equal(parseForeground('  topResumedActivity=ActivityRecord{8c1d2e u0 com.studio.oceandive/com.unity3d.player.UnityPlayerActivity t42}'), 'com.studio.oceandive');
  assert.equal(parseForeground('    mResumedActivity: ActivityRecord{1 u0 com.oculus.vrshell/.MainActivity t3}'), 'com.oculus.vrshell');
  assert.equal(parseForeground(''), null);
});

test('thermique : maximum des capteurs', () => {
  const txt = `  Temperature{mValue=38.5, mType=0, mName=cpu0, mStatus=0}
  Temperature{mValue=41.2, mType=0, mName=gpu, mStatus=0}
  Temperature{mValue=-273.0, mType=3, mName=bad, mStatus=0}`;
  assert.equal(parseThermal(txt), 41.2);
  assert.equal(parseThermal(''), null);
});

test('port du casque', () => {
  assert.equal(parseWorn('Proximity: true'), true);
  assert.equal(parseWorn('mHeadsetMounted=false'), false);
  assert.equal(parseWorn('rien d’exploitable'), null);
  assert.equal(parseWorn(undefined), null);
});

test('découpage des sections de la sonde', () => {
  const out = `@@REGIE:battery@@\n${BATTERY}\n@@REGIE:wifi@@\nRSSI: -60,\n@@REGIE:activity@@\n@@REGIE:thermal@@\n@@REGIE:prox@@\n@@REGIE:model@@\nQuest 3\n`;
  const s = splitSections(out);
  assert.equal(parseBattery(s.battery).level, 76);
  assert.equal(s.activity, '');
  assert.equal(s.model, 'Quest 3');
  for (const sec of ['battery', 'wifi', 'activity', 'thermal', 'prox', 'model']) assert.ok(PROBE_SCRIPT.includes(`@@REGIE:${sec}@@`));
});

test('paquets, activité résolue, appareils, IP', () => {
  assert.deepEqual(parsePackages('package:com.b.app\npackage:com.a.app\n\n'), ['com.a.app', 'com.b.app']);
  assert.equal(parseResolvedActivity('priority=0 preferredOrder=0\ncom.studio.forest/com.unity3d.player.UnityPlayerActivity\n'), 'com.studio.forest/com.unity3d.player.UnityPlayerActivity');
  assert.equal(parseResolvedActivity('No activity found'), null);
  assert.deepEqual(parseDevices('List of devices attached\n1WMHH000000000\tdevice\n192.168.50.107:5555\toffline\n\n'), [
    { serial: '1WMHH000000000', state: 'device' },
    { serial: '192.168.50.107:5555', state: 'offline' },
  ]);
  assert.equal(parseWlanIp('3: wlan0: <BROADCAST>\n    inet 192.168.50.107/24 brd 192.168.50.255 scope global wlan0'), '192.168.50.107');
});

test('noms de paquets : refuse l’injection shell', () => {
  assert.ok(isSafePackage('com.studio.forest_vr'));
  assert.ok(!isSafePackage('com.x; reboot'));
  assert.ok(!isSafePackage('com.x$(id)'));
  assert.ok(!isSafePackage('reboot'));
});
