#!/usr/bin/env node
// Faux binaire adb pour les tests : répond comme un Quest 3 joignable en Wi-Fi.
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_ADB_LOG) appendFileSync(process.env.FAKE_ADB_LOG, JSON.stringify(args) + '\n');
const [first, , cmd, ...rest] = args;
const out = (s) => { process.stdout.write(s); process.exit(0); };
if (first === 'connect') out(`connected to ${args[1]}\n`);
if (first === 'devices') out('List of devices attached\n2G0YC1ZF8B0001\tdevice\n192.168.50.101:5555\tdevice\n\n');
if (args[1] === '192.168.50.199:5555') { process.stderr.write("error: device '192.168.50.199:5555' not found\n"); process.exit(1); }
if (first === '-s' && cmd === 'shell') {
  const sh = rest.join(' ');
  if (sh.includes('@@REGIE:battery@@')) out(`@@REGIE:battery@@
  AC powered: false
  USB powered: false
  status: 3
  level: 64
  scale: 100
  temperature: 335
@@REGIE:wifi@@
mWifiInfo SSID: "REGIE-XR", BSSID: aa:bb, RSSI: -61, Link speed: 866Mbps,
@@REGIE:activity@@
  topResumedActivity=ActivityRecord{abc u0 com.studio.forest/com.unity3d.player.UnityPlayerActivity t9}
@@REGIE:thermal@@
  Temperature{mValue=39.0, mType=0, mName=cpu0, mStatus=0}
@@REGIE:prox@@
@@REGIE:model@@
Quest 3
`);
  if (sh.startsWith('pm list packages')) out('package:com.studio.forest\npackage:com.festival.player360\n');
  if (sh.startsWith('cmd package resolve-activity')) out('priority=0\ncom.studio.forest/com.unity3d.player.UnityPlayerActivity\n');
  if (sh.startsWith('am start')) out('Starting: Intent { cmp=com.studio.forest/... }\n');
  out('');
}
if (first === '-s' && cmd === 'install') out('Performing Streamed Install\nSuccess\n');
out('');
