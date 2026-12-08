import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEntry, HeadsetConfig, JournalEntry } from './types.ts';

export interface Settings {
  pollMs: number;
  remoteMediaDir: string;
  lowBattery: number; // %
  hotTempC: number;
}

export interface Config {
  headsets: HeadsetConfig[];
  groups: string[];
  apps: AppEntry[]; // libellés lisibles pour les noms de paquets
  settings: Settings;
}

export const defaultSettings = (): Settings => ({
  pollMs: 5_000,
  remoteMediaDir: '/sdcard/Movies/Regie',
  lowBattery: 20,
  hotTempC: 42,
});

/** Stockage en fichiers simples dans data/ : config.json (éditable à la main) et journal.jsonl. */
export class Store {
  readonly dir: string;
  readonly libraryDir: string;
  private configPath: string;
  private journalPath: string;
  config: Config;

  constructor(dir: string) {
    this.dir = dir;
    this.libraryDir = join(dir, 'library');
    mkdirSync(this.libraryDir, { recursive: true });
    this.configPath = join(dir, 'config.json');
    this.journalPath = join(dir, 'journal.jsonl');
    this.config = this.load();
  }

  private load(): Config {
    if (!existsSync(this.configPath)) return { headsets: [], groups: [], apps: [], settings: defaultSettings() };
    const raw = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<Config>;
    return {
      headsets: (raw.headsets ?? []).map((h) => ({ ...h, groups: h.groups ?? [], lockedApp: h.lockedApp ?? null })),
      groups: raw.groups ?? [],
      apps: raw.apps ?? [],
      settings: { ...defaultSettings(), ...(raw.settings ?? {}) },
    };
  }

  save() {
    const tmp = `${this.configPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.config, null, 2));
    renameSync(tmp, this.configPath);
  }

  log(entry: Omit<JournalEntry, 'at'>): JournalEntry {
    const e: JournalEntry = { at: Date.now(), ...entry };
    appendFileSync(this.journalPath, JSON.stringify(e) + '\n');
    return e;
  }

  journal(limit = 200): JournalEntry[] {
    if (!existsSync(this.journalPath)) return [];
    const lines = readFileSync(this.journalPath, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map((l) => JSON.parse(l) as JournalEntry).reverse();
  }

  journalCsv(): string {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = this.journal(Number.MAX_SAFE_INTEGER).reverse();
    return ['date;action;casques;detail;ok', ...rows.map((r) => [new Date(r.at).toISOString(), esc(r.action), esc(r.targets.join(' ')), esc(r.detail ?? ''), r.ok ? 'oui' : 'non'].join(';'))].join('\n');
  }
}
