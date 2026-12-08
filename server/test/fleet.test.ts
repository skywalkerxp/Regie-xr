import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SimDriver } from '../src/drivers.ts';
import { Fleet } from '../src/fleet.ts';
import { Store } from '../src/store.ts';
import { buildServer } from '../src/http.ts';

function setup(n = 25) {
  const dir = mkdtempSync(join(tmpdir(), 'regie-'));
  const store = new Store(dir);
  const fleet = new Fleet(new SimDriver(), store);
  for (let i = 1; i <= n; i++) fleet.upsert({ name: `Casque ${i}`, address: `10.0.0.${i}:5555`, groups: [i % 2 ? 'Salle A' : 'Salle B'] });
  return { dir, store, fleet, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('relevé de 25 casques et ciblage par groupe', async () => {
  const { fleet, done } = setup();
  await fleet.pollOnce();
  const all = fleet.list();
  assert.equal(all.length, 25);
  assert.ok(all.every((h) => h.status.online && h.status.battery !== null && h.installedApps.length > 0));
  assert.equal(fleet.resolve({ group: 'Salle A' }).length, 13);
  assert.equal(fleet.resolve({ all: true }).length, 25);
  done();
});

test('lancer et arrêter sur un groupe, journalisé', async () => {
  const { fleet, store, done } = setup();
  const res = await fleet.command('launch', fleet.resolve({ group: 'Salle B' }), 'com.studio.oceandive');
  assert.equal(res.length, 12);
  assert.ok(res.every((r) => r.ok));
  await fleet.pollOnce();
  assert.ok(fleet.resolve({ group: 'Salle B' }).every((h) => h.status.foregroundApp === 'com.studio.oceandive'));
  assert.ok(fleet.resolve({ group: 'Salle A' }).every((h) => h.status.foregroundApp === null));
  await fleet.command('stop', fleet.resolve({ group: 'Salle B' }));
  await fleet.pollOnce();
  assert.ok(fleet.list().every((h) => h.status.foregroundApp === null));
  const j = store.journal().filter((e) => !e.action.startsWith('Casque'));
  assert.equal(j[0].action, 'Arrêter l’app en cours');
  assert.equal(j[1].action, 'Lancer com.studio.oceandive');
  assert.equal(j[1].targets.length, 12);
  done();
});

test('une app absente donne un échec par casque, sans bloquer les autres', async () => {
  const { fleet, done } = setup(3);
  const res = await fleet.command('launch', fleet.list(), 'com.absente.app');
  assert.ok(res.every((r) => !r.ok && r.error?.includes('installée')));
  done();
});

test('pseudo-kiosque : l’app verrouillée est relancée', async () => {
  const { fleet, done } = setup(2);
  const [h] = fleet.list();
  fleet.setLockedApp([h.id], 'com.festival.player360');
  await fleet.pollOnce();
  await fleet.pollOnce();
  assert.equal(fleet.get(h.id)!.status.foregroundApp, 'com.festival.player360');
  // Arrêter l'app retire le verrouillage pour qu'elle ne soit pas relancée.
  await fleet.command('stop', [h]);
  await fleet.pollOnce();
  assert.equal(fleet.get(h.id)!.lockedApp, null);
  assert.equal(fleet.get(h.id)!.status.foregroundApp, null);
  done();
});

test('la configuration survit à un redémarrage du serveur', () => {
  const { dir, fleet, done } = setup(4);
  fleet.setGroups([fleet.list()[0].id], 'VIP', true);
  const again = new Fleet(new SimDriver(), new Store(dir));
  assert.equal(again.list().length, 4);
  assert.ok(again.list()[0].groups.includes('VIP'));
  done();
});

test('API HTTP : commande, installation d’APK, export du journal', async () => {
  const { fleet, store, done } = setup(5);
  const app = await buildServer(fleet);
  await fleet.pollOnce();

  const bad = await app.inject({ method: 'POST', url: '/api/command', payload: { command: 'launch', target: { all: true }, arg: 'x; reboot' } });
  assert.equal(bad.statusCode, 400);

  const ok = await app.inject({ method: 'POST', url: '/api/command', payload: { command: 'launch', target: { group: 'Salle A' }, arg: 'com.studio.forestexperience' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().length, 3);

  writeFileSync(join(store.libraryDir, 'Expo Demo.apk'), 'fake');
  const finished = new Promise((r) => fleet.once('jobDone', r));
  const job = await app.inject({ method: 'POST', url: '/api/jobs', payload: { file: 'Expo Demo.apk', target: { all: true } } });
  assert.equal(job.json().kind, 'install');
  await finished;
  assert.ok(fleet.list().every((h) => h.job?.state === 'done' && h.installedApps.includes('com.sim.expo_demo')));

  const missing = await app.inject({ method: 'POST', url: '/api/jobs', payload: { file: '../../etc/passwd', target: { all: true } } });
  assert.equal(missing.statusCode, 404);

  const csv = await app.inject({ method: 'GET', url: '/api/journal.csv' });
  assert.match(csv.body, /Installation de Expo Demo\.apk/);
  await app.close();
  done();
});
