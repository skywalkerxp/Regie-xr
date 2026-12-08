/**
 * Lecture de l'état d'un Quest à partir des sorties texte d'ADB.
 * Une seule commande `adb shell` exécute toutes les sondes, séparées par des marqueurs,
 * pour limiter le coût d'un relevé (25 casques toutes les 5 s).
 */

export const PROBE_SECTIONS = ['battery', 'wifi', 'activity', 'thermal', 'prox', 'model'] as const;
type Section = (typeof PROBE_SECTIONS)[number];

const marker = (s: Section) => `@@REGIE:${s}@@`;

export const PROBE_SCRIPT = [
  `echo ${marker('battery')}; dumpsys battery`,
  `echo ${marker('wifi')}; dumpsys wifi | grep -m 3 -E 'mWifiInfo|RSSI'`,
  `echo ${marker('activity')}; dumpsys activity activities | grep -m 2 -E 'topResumedActivity|mResumedActivity'`,
  `echo ${marker('thermal')}; dumpsys thermalservice | grep -E 'Temperature\\{'`,
  // État du capteur de proximité sur Quest : à valider sur un vrai casque, la sortie varie selon la version du système.
  `echo ${marker('prox')}; dumpsys vrpowermanager 2>/dev/null | grep -i -m 5 -E 'prox|headset|mounted|worn'`,
  `echo ${marker('model')}; getprop ro.product.model`,
].join('; ');

export function splitSections(out: string): Partial<Record<Section, string>> {
  const res: Partial<Record<Section, string>> = {};
  const re = /@@REGIE:(\w+)@@/g;
  const hits: { name: Section; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(out))) hits.push({ name: m[1] as Section, start: m.index, end: re.lastIndex });
  hits.forEach((h, i) => {
    const stop = i + 1 < hits.length ? hits[i + 1].start : out.length;
    res[h.name] = out.slice(h.end, stop).trim();
  });
  return res;
}

export interface BatteryInfo {
  level: number | null;
  charging: boolean | null;
  tempC: number | null;
}

export function parseBattery(txt: string | undefined): BatteryInfo {
  if (!txt) return { level: null, charging: null, tempC: null };
  const num = (key: string) => {
    const m = txt.match(new RegExp(`^\\s*${key}:\\s*(-?\\d+)`, 'mi'));
    return m ? Number(m[1]) : null;
  };
  const bool = (key: string) => {
    const m = txt.match(new RegExp(`^\\s*${key}:\\s*(true|false)`, 'mi'));
    return m ? m[1] === 'true' : null;
  };
  const level = num('level');
  const scale = num('scale');
  const status = num('status'); // 2 = en charge, 5 = pleine
  const powered = [bool('AC powered'), bool('USB powered'), bool('Wireless powered')];
  const temp = num('temperature'); // en dixièmes de °C
  let charging: boolean | null = null;
  if (status !== null) charging = status === 2 || status === 5;
  else if (powered.some((p) => p !== null)) charging = powered.some((p) => p === true);
  return {
    level: level === null ? null : scale && scale !== 100 ? Math.round((level * 100) / scale) : level,
    charging,
    tempC: temp === null ? null : temp / 10,
  };
}

export function parseWifi(txt: string | undefined): { rssi: number | null; ssid: string | null } {
  if (!txt) return { rssi: null, ssid: null };
  const r = txt.match(/RSSI:\s*(-?\d+)/);
  const s = txt.match(/SSID:\s*"?([^",]+)"?,/);
  const rssi = r ? Number(r[1]) : null;
  return { rssi: rssi !== null && rssi < 0 && rssi > -127 ? rssi : null, ssid: s ? s[1].trim() : null };
}

export function parseForeground(txt: string | undefined): string | null {
  if (!txt) return null;
  const m = txt.match(/u\d+\s+([A-Za-z0-9_.]+)\//);
  return m ? m[1] : null;
}

export function parseThermal(txt: string | undefined): number | null {
  if (!txt) return null;
  const values = [...txt.matchAll(/mValue=(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])).filter((v) => v > 0 && v < 150);
  return values.length ? Math.max(...values) : null;
}

/** Renvoie true (porté), false (posé) ou null si la sortie ne permet pas de conclure. */
export function parseWorn(txt: string | undefined): boolean | null {
  if (!txt) return null;
  const t = txt.toLowerCase();
  if (/(prox\w*|headset\w*|mounted|worn)\s*[:=]\s*(true|near|1|mounted|on)\b/.test(t)) return true;
  if (/(prox\w*|headset\w*|mounted|worn)\s*[:=]\s*(false|far|0|unmounted|off)\b/.test(t)) return false;
  return null;
}

export function parsePackages(txt: string): string[] {
  return txt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('package:'))
    .map((l) => l.slice('package:'.length))
    .sort();
}

/** `cmd package resolve-activity --brief <pkg>` : la dernière ligne vaut « pkg/.Activity ». */
export function parseResolvedActivity(txt: string): string | null {
  const lines = txt.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1);
  return last && /^[\w.]+\/[\w.$]+$/.test(last) ? last : null;
}

/** `adb devices` : liste des numéros de série et leur état. */
export function parseDevices(txt: string): { serial: string; state: string }[] {
  return txt
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && p[0])
    .map(([serial, state]) => ({ serial, state }));
}

export function parseWlanIp(txt: string): string | null {
  const m = txt.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

/** Les noms de paquets passent dans un shell distant : on n'accepte que les caractères légitimes. */
export function isSafePackage(p: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(p);
}
