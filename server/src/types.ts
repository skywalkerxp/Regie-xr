/** État d'un casque tel que vu par la régie. */
export interface HeadsetStatus {
  online: boolean;
  lastSeen: number | null; // epoch ms
  battery: number | null; // %
  charging: boolean | null;
  batteryTempC: number | null;
  maxTempC: number | null; // température max des capteurs thermiques
  wifiRssi: number | null; // dBm
  wifiSsid: string | null;
  foregroundApp: string | null; // nom de paquet Android
  worn: boolean | null; // null = inconnu
  model: string | null;
  error: string | null;
}

export interface HeadsetConfig {
  id: string; // identifiant stable (ex. "Q07")
  name: string; // nom affiché, = étiquette physique
  address: string; // ip:port pour ADB Wi-Fi, ou numéro de série USB
  groups: string[];
  lockedApp: string | null; // pseudo-kiosque : relancer cette app si elle n'est plus au premier plan
}

export interface Headset extends HeadsetConfig {
  status: HeadsetStatus;
  installedApps: string[];
  job: JobProgress | null;
}

export interface JobProgress {
  id: string;
  kind: 'install' | 'push';
  label: string;
  state: 'queued' | 'running' | 'done' | 'error';
  message?: string;
}

export interface AppEntry {
  packageName: string;
  label: string;
}

export interface JournalEntry {
  at: number;
  action: string;
  targets: string[];
  detail?: string;
  ok: boolean;
}

export const emptyStatus = (): HeadsetStatus => ({
  online: false,
  lastSeen: null,
  battery: null,
  charging: null,
  batteryTempC: null,
  maxTempC: null,
  wifiRssi: null,
  wifiSsid: null,
  foregroundApp: null,
  worn: null,
  model: null,
  error: null,
});
