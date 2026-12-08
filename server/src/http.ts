import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createWriteStream, existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { WebSocket } from 'ws';
import type { CommandName, Fleet } from './fleet.ts';
import { isSafePackage } from './parsers.ts';

type Target = { ids?: string[]; group?: string; all?: boolean };

const COMMANDS: CommandName[] = ['launch', 'stop', 'volume', 'keepAwake', 'reboot'];

export async function buildServer(fleet: Fleet, opts: { webDir?: string; logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024 });
  const store = fleet.store;
  const clients = new Set<WebSocket>();

  await app.register(websocket);
  await app.register(multipart, { limits: { fileSize: 64 * 1024 * 1024 * 1024 } });

  const broadcast = (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const c of clients) if (c.readyState === 1) c.send(data);
  };
  const snapshot = () => ({
    driver: fleet.driver.kind,
    headsets: fleet.list(),
    groups: store.config.groups,
    apps: store.config.apps,
    settings: store.config.settings,
  });
  const sendConfig = () => broadcast({ type: 'config', groups: store.config.groups, apps: store.config.apps, settings: store.config.settings });

  fleet.on('headset', (h) => broadcast({ type: 'headset', headset: h }));
  fleet.on('removed', (id) => broadcast({ type: 'removed', id }));
  fleet.on('journal', (entry) => broadcast({ type: 'journal', entry }));

  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.send(JSON.stringify({ type: 'snapshot', ...snapshot(), journal: store.journal(100) }));
    socket.on('close', () => clients.delete(socket));
  });

  app.get('/api/state', async () => snapshot());
  app.get('/api/journal', async () => store.journal(500));
  app.get('/api/journal.csv', async (_req, reply) => {
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="journal-regie.csv"');
    return '﻿' + store.journalCsv();
  });

  // ----- casques -----
  app.post<{ Body: { name: string; address: string; groups?: string[] } }>('/api/headsets', async (req, reply) => {
    const { name, address, groups } = req.body ?? ({} as never);
    if (!name?.trim() || !address?.trim()) return reply.code(400).send({ error: 'Nom et adresse requis' });
    const h = fleet.upsert({ name: name.trim(), address: address.trim(), groups: groups ?? [] });
    sendConfig();
    return h;
  });
  app.patch<{ Params: { id: string }; Body: { name?: string; address?: string } }>('/api/headsets/:id', async (req, reply) => {
    const h = fleet.get(req.params.id);
    if (!h) return reply.code(404).send({ error: 'Casque inconnu' });
    return fleet.upsert({ id: h.id, name: req.body?.name?.trim() || h.name, address: req.body?.address?.trim() || h.address });
  });
  app.delete<{ Params: { id: string } }>('/api/headsets/:id', async (req) => {
    fleet.remove(req.params.id);
    return { ok: true };
  });

  app.get('/api/usb', async () => fleet.driver.listUsb());
  app.post<{ Params: { serial: string }; Body: { name?: string } }>('/api/usb/:serial/adopt', async (req, reply) => {
    try {
      const address = await fleet.driver.enableWifi(req.params.serial);
      const existing = fleet.list().find((h) => h.address === address);
      const h = fleet.upsert({ id: existing?.id, name: req.body?.name?.trim() || existing?.name || req.params.serial, address });
      return h;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // ----- commandes -----
  app.post<{ Body: { command: CommandName; target: Target; arg?: string } }>('/api/command', async (req, reply) => {
    const { command, target, arg } = req.body ?? ({} as never);
    if (!COMMANDS.includes(command)) return reply.code(400).send({ error: 'Commande inconnue' });
    if ((command === 'launch' || (command === 'stop' && arg)) && !isSafePackage(arg ?? '')) return reply.code(400).send({ error: 'Nom de paquet invalide' });
    const targets = fleet.resolve(target ?? {});
    if (!targets.length) return reply.code(400).send({ error: 'Aucun casque ciblé' });
    return fleet.command(command, targets, arg);
  });

  // ----- groupes, verrouillage, apps, réglages -----
  app.post<{ Body: { name: string; ids: string[]; member?: boolean } }>('/api/groups', async (req, reply) => {
    const name = req.body?.name?.trim();
    if (!name) return reply.code(400).send({ error: 'Nom de groupe requis' });
    fleet.setGroups(req.body.ids ?? [], name, req.body.member !== false);
    sendConfig();
    return { ok: true };
  });
  app.delete<{ Params: { name: string } }>('/api/groups/:name', async (req) => {
    fleet.deleteGroup(req.params.name);
    sendConfig();
    return { ok: true };
  });
  app.post<{ Body: { ids: string[]; pkg: string | null } }>('/api/lock', async (req, reply) => {
    const pkg = req.body?.pkg ?? null;
    if (pkg && !isSafePackage(pkg)) return reply.code(400).send({ error: 'Nom de paquet invalide' });
    fleet.setLockedApp(req.body?.ids ?? [], pkg);
    return { ok: true };
  });
  app.put<{ Body: { packageName: string; label: string } }>('/api/apps', async (req, reply) => {
    const { packageName, label } = req.body ?? ({} as never);
    if (!isSafePackage(packageName ?? '')) return reply.code(400).send({ error: 'Nom de paquet invalide' });
    const apps = store.config.apps.filter((a) => a.packageName !== packageName);
    if (label?.trim()) apps.push({ packageName, label: label.trim() });
    store.config.apps = apps.sort((a, b) => a.label.localeCompare(b.label, 'fr'));
    store.save();
    sendConfig();
    return { ok: true };
  });
  app.patch<{ Body: Partial<typeof store.config.settings> }>('/api/settings', async (req) => {
    const b = req.body ?? {};
    const s = store.config.settings;
    if (typeof b.pollMs === 'number') s.pollMs = Math.max(2_000, Math.min(60_000, b.pollMs));
    if (typeof b.lowBattery === 'number') s.lowBattery = b.lowBattery;
    if (typeof b.hotTempC === 'number') s.hotTempC = b.hotTempC;
    if (typeof b.remoteMediaDir === 'string' && /^\/sdcard\/[\w\-./]+$/.test(b.remoteMediaDir) && !b.remoteMediaDir.includes('..')) s.remoteMediaDir = b.remoteMediaDir;
    store.save();
    sendConfig();
    return s;
  });

  // ----- bibliothèque (APK et médias) -----
  const library = () =>
    readdirSync(store.libraryDir)
      .filter((f) => !f.startsWith('.'))
      .map((f) => ({ name: f, size: statSync(join(store.libraryDir, f)).size, kind: extname(f).toLowerCase() === '.apk' ? 'apk' : 'media' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

  app.get('/api/library', async () => library());
  app.post('/api/library', async (req, reply) => {
    const saved: string[] = [];
    for await (const part of req.files()) {
      const name = basename(part.filename).replace(/[^\w.\- ()]/g, '_');
      if (!name || name.startsWith('.')) return reply.code(400).send({ error: 'Nom de fichier invalide' });
      await pipeline(part.file, createWriteStream(join(store.libraryDir, name)));
      saved.push(name);
    }
    broadcast({ type: 'library', files: library() });
    return { saved };
  });
  app.delete<{ Params: { name: string } }>('/api/library/:name', async (req) => {
    const p = join(store.libraryDir, basename(req.params.name));
    if (existsSync(p)) unlinkSync(p);
    broadcast({ type: 'library', files: library() });
    return { ok: true };
  });

  app.post<{ Body: { file: string; target: Target } }>('/api/jobs', async (req, reply) => {
    const name = basename(req.body?.file ?? '');
    const path = join(store.libraryDir, name);
    if (!name || !existsSync(path)) return reply.code(404).send({ error: 'Fichier introuvable dans la bibliothèque' });
    const targets = fleet.resolve(req.body.target ?? {});
    if (!targets.length) return reply.code(400).send({ error: 'Aucun casque ciblé' });
    const kind = extname(name).toLowerCase() === '.apk' ? 'install' : 'push';
    return { jobId: fleet.runJob(kind, path, name, targets), kind };
  });
  app.post<{ Body: { ids: string[] } }>('/api/jobs/clear', async (req) => {
    fleet.clearJob(req.body?.ids ?? []);
    return { ok: true };
  });

  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api') ? reply.code(404).send({ error: 'Introuvable' }) : reply.sendFile('index.html')));
  }

  return app;
}
