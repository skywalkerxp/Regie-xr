import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mapLimit } from './adb.ts';
import type { Driver } from './drivers.ts';
import type { Store } from './store.ts';
import { emptyStatus, type Headset, type HeadsetConfig, type JobProgress, type JournalEntry } from './types.ts';

export type CommandName = 'launch' | 'stop' | 'volume' | 'keepAwake' | 'reboot';

export interface CommandResult {
  id: string;
  ok: boolean;
  error?: string;
}

/**
 * Cœur de la régie : garde l'état de chaque casque, le relève à intervalle fixe,
 * exécute les commandes sur un casque, un groupe ou toute la flotte, et journalise tout.
 * Émet 'headset' (un casque a changé) et 'journal' (nouvelle entrée).
 */
export class Fleet extends EventEmitter {
  private headsets = new Map<string, Headset>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private pkgRefreshAt = new Map<string, number>();
  private relaunching = new Set<string>();

  constructor(
    readonly driver: Driver,
    readonly store: Store,
    private concurrency = 8,
  ) {
    super();
    for (const c of store.config.headsets) this.headsets.set(c.id, this.fresh(c));
  }

  private fresh(c: HeadsetConfig): Headset {
    return { ...c, status: emptyStatus(), installedApps: [], job: null };
  }

  list(): Headset[] {
    return [...this.headsets.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  }

  get(id: string) {
    return this.headsets.get(id);
  }

  /** Résout une cible : liste d'ids, nom de groupe, ou « all ». */
  resolve(target: { ids?: string[]; group?: string; all?: boolean }): Headset[] {
    if (target.all) return this.list();
    if (target.group) return this.list().filter((h) => h.groups.includes(target.group!));
    return (target.ids ?? []).map((id) => this.headsets.get(id)).filter((h): h is Headset => !!h);
  }

  // ---------- configuration ----------

  private persist() {
    this.store.config.headsets = this.list().map(({ id, name, address, groups, lockedApp }) => ({ id, name, address, groups, lockedApp }));
    const used = new Set(this.store.config.headsets.flatMap((h) => h.groups));
    this.store.config.groups = [...new Set([...this.store.config.groups, ...used])].sort((a, b) => a.localeCompare(b, 'fr'));
    this.store.save();
  }

  upsert(c: Partial<HeadsetConfig> & { address: string; name: string }): Headset {
    const existing = c.id ? this.headsets.get(c.id) : this.list().find((h) => h.address === c.address);
    const id = existing?.id ?? c.id ?? this.nextId();
    const merged: Headset = existing
      ? { ...existing, ...c, id }
      : this.fresh({ id, name: c.name, address: c.address, groups: c.groups ?? [], lockedApp: c.lockedApp ?? null });
    this.headsets.set(id, merged);
    this.persist();
    this.emit('headset', merged);
    return merged;
  }

  remove(id: string) {
    this.headsets.delete(id);
    this.persist();
    this.emit('removed', id);
  }

  private nextId() {
    let n = this.headsets.size + 1;
    while (this.headsets.has(`Q${String(n).padStart(2, '0')}`)) n++;
    return `Q${String(n).padStart(2, '0')}`;
  }

  setGroups(ids: string[], group: string, member: boolean) {
    for (const h of this.resolve({ ids })) {
      const set = new Set(h.groups);
      if (member) set.add(group);
      else set.delete(group);
      h.groups = [...set].sort();
      this.emit('headset', h);
    }
    if (!this.store.config.groups.includes(group)) this.store.config.groups.push(group);
    this.persist();
  }

  deleteGroup(group: string) {
    for (const h of this.list()) {
      if (h.groups.includes(group)) {
        h.groups = h.groups.filter((g) => g !== group);
        this.emit('headset', h);
      }
    }
    this.store.config.groups = this.store.config.groups.filter((g) => g !== group);
    this.persist();
  }

  setLockedApp(ids: string[], pkg: string | null) {
    for (const h of this.resolve({ ids })) {
      h.lockedApp = pkg;
      this.emit('headset', h);
    }
    this.persist();
    this.log({ action: pkg ? `Verrouillage sur ${pkg}` : 'Fin du verrouillage', targets: ids, ok: true });
  }

  // ---------- relevés ----------

  start() {
    if (this.timer) return;
    const tick = async () => {
      await this.pollOnce();
      this.timer = setTimeout(tick, this.store.config.settings.pollMs);
    };
    this.timer = setTimeout(tick, 0);
  }

  stopPolling() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async pollOnce() {
    if (this.polling) return;
    this.polling = true;
    try {
      await mapLimit(this.list(), this.concurrency, (h) => this.pollHeadset(h));
    } finally {
      this.polling = false;
    }
  }

  private async pollHeadset(h: Headset) {
    let res = await this.driver.probe(h);
    if (!res.online) {
      // Tente une reconnexion ADB Wi-Fi puis un second relevé.
      if (await this.driver.connect(h).catch(() => false)) res = await this.driver.probe(h);
    }
    const wasOnline = h.status.online;
    h.status = { ...res, lastSeen: res.online ? Date.now() : h.status.lastSeen };
    if (res.online) {
      const last = this.pkgRefreshAt.get(h.id) ?? 0;
      if (!wasOnline || Date.now() - last > 60_000) {
        h.installedApps = await this.driver.listPackages(h).catch(() => h.installedApps);
        this.pkgRefreshAt.set(h.id, Date.now());
      }
      await this.watchdog(h);
    }
    if (wasOnline !== res.online) this.log({ action: res.online ? 'Casque en ligne' : 'Casque hors ligne', targets: [h.id], ok: res.online, detail: res.error ?? undefined });
    this.emit('headset', h);
  }

  /** Pseudo-kiosque : si une app est verrouillée et n'est plus au premier plan, on la relance. */
  private async watchdog(h: Headset) {
    if (!h.lockedApp || h.status.foregroundApp === h.lockedApp || this.relaunching.has(h.id)) return;
    this.relaunching.add(h.id);
    try {
      await this.driver.launch(h, h.lockedApp);
      h.status.foregroundApp = h.lockedApp;
      this.log({ action: `Relance automatique de ${h.lockedApp}`, targets: [h.id], ok: true });
    } catch (e) {
      this.log({ action: `Relance automatique de ${h.lockedApp}`, targets: [h.id], ok: false, detail: (e as Error).message });
    } finally {
      this.relaunching.delete(h.id);
    }
  }

  // ---------- commandes ----------

  private log(e: Omit<JournalEntry, 'at'>) {
    const entry = this.store.log(e);
    this.emit('journal', entry);
    return entry;
  }

  async command(name: CommandName, targets: Headset[], arg?: string): Promise<CommandResult[]> {
    const label: Record<CommandName, string> = {
      launch: `Lancer ${arg}`,
      stop: `Arrêter ${arg ?? 'l’app en cours'}`,
      volume: `Volume ${arg}`,
      keepAwake: arg === 'off' ? 'Veille normale' : 'Garder éveillé',
      reboot: 'Redémarrer',
    };
    const results = await mapLimit(targets, Math.max(this.concurrency, 25), async (h): Promise<CommandResult> => {
      try {
        switch (name) {
          case 'launch':
            if (!arg) throw new Error('Aucune app choisie');
            await this.driver.launch(h, arg);
            h.status.foregroundApp = arg;
            break;
          case 'stop': {
            const pkg = arg ?? h.status.foregroundApp;
            if (!pkg) return { id: h.id, ok: true };
            if (h.lockedApp === pkg) h.lockedApp = null; // sinon le pseudo-kiosque la relancerait
            await this.driver.stop(h, pkg);
            if (h.status.foregroundApp === pkg) h.status.foregroundApp = null;
            break;
          }
          case 'volume':
            await this.driver.volume(h, (arg as 'up' | 'down' | 'mute') ?? 'up');
            break;
          case 'keepAwake':
            await this.driver.keepAwake(h, arg !== 'off');
            break;
          case 'reboot':
            await this.driver.reboot(h);
            break;
        }
        this.emit('headset', h);
        return { id: h.id, ok: true };
      } catch (e) {
        return { id: h.id, ok: false, error: (e as Error).message };
      }
    });
    if (name === 'stop') this.persist();
    const failed = results.filter((r) => !r.ok);
    this.log({
      action: label[name],
      targets: targets.map((t) => t.id),
      ok: failed.length === 0,
      detail: failed.length ? failed.map((f) => `${f.id} : ${f.error}`).join(' | ') : undefined,
    });
    return results;
  }

  /** Installation d'APK ou envoi de média en tâche de fond, avec progression par casque. */
  runJob(kind: JobProgress['kind'], filePath: string, label: string, targets: Headset[]): string {
    const jobId = randomUUID();
    for (const h of targets) {
      h.job = { id: jobId, kind, label, state: 'queued' };
      this.emit('headset', h);
    }
    void (async () => {
      // Les transferts sont limités à 5 en parallèle pour ne pas saturer le Wi-Fi.
      const results = await mapLimit(targets, 5, async (h) => {
        h.job = { id: jobId, kind, label, state: 'running' };
        this.emit('headset', h);
        try {
          if (kind === 'install') {
            await this.driver.install(h, filePath);
            h.installedApps = await this.driver.listPackages(h).catch(() => h.installedApps);
          } else await this.driver.push(h, filePath, this.store.config.settings.remoteMediaDir);
          h.job = { id: jobId, kind, label, state: 'done' };
          return { id: h.id, ok: true as const };
        } catch (e) {
          h.job = { id: jobId, kind, label, state: 'error', message: (e as Error).message };
          return { id: h.id, ok: false as const, error: (e as Error).message };
        } finally {
          this.emit('headset', h);
        }
      });
      const failed = results.filter((r) => !r.ok);
      this.log({
        action: kind === 'install' ? `Installation de ${label}` : `Envoi de ${label}`,
        targets: targets.map((t) => t.id),
        ok: failed.length === 0,
        detail: failed.length ? failed.map((f) => `${f.id} : ${'error' in f ? f.error : ''}`).join(' | ') : undefined,
      });
      this.emit('jobDone', jobId);
    })();
    return jobId;
  }

  clearJob(ids: string[]) {
    for (const h of this.resolve({ ids })) {
      if (h.job && (h.job.state === 'done' || h.job.state === 'error')) {
        h.job = null;
        this.emit('headset', h);
      }
    }
  }
}
