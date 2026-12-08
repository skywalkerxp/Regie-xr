// Copie des types du serveur utilisés par l'interface.
export interface HeadsetStatus {
  online: boolean;
  lastSeen: number | null;
  battery: number | null;
  charging: boolean | null;
  batteryTempC: number | null;
  maxTempC: number | null;
  wifiRssi: number | null;
  wifiSsid: string | null;
  foregroundApp: string | null;
  worn: boolean | null;
  model: string | null;
  error: string | null;
}
export interface JobProgress {
  id: string;
  kind: 'install' | 'push';
  label: string;
  state: 'queued' | 'running' | 'done' | 'error';
  message?: string;
}
export interface Headset {
  id: string;
  name: string;
  address: string;
  groups: string[];
  lockedApp: string | null;
  status: HeadsetStatus;
  installedApps: string[];
  job: JobProgress | null;
}
export interface AppEntry {
  packageName: string;
  label: string;
}
export interface Settings {
  pollMs: number;
  remoteMediaDir: string;
  lowBattery: number;
  hotTempC: number;
}
export interface JournalEntry {
  at: number;
  action: string;
  targets: string[];
  detail?: string;
  ok: boolean;
}
export interface LibraryFile {
  name: string;
  size: number;
  kind: 'apk' | 'media';
}
export type Target = { ids?: string[]; group?: string; all?: boolean };
export interface CommandResult {
  id: string;
  ok: boolean;
  error?: string;
}
