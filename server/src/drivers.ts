import { basename } from 'node:path';
import { runAdb } from './adb.ts';
import type { HeadsetConfig, HeadsetStatus } from './types.ts';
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
} from './parsers.ts';

export type ProbeResult = Omit<HeadsetStatus, 'lastSeen'>;

export interface UsbDevice {
  serial: string;
  model: string | null;
}

/** Tout ce que la régie sait faire sur un casque. Deux implémentations : ADB réel et flotte simulée. */
export interface Driver {
  readonly kind: 'adb' | 'sim';
  connect(h: HeadsetConfig): Promise<boolean>;
  probe(h: HeadsetConfig): Promise<ProbeResult>;
  listPackages(h: HeadsetConfig): Promise<string[]>;
  launch(h: HeadsetConfig, pkg: string): Promise<void>;
  stop(h: HeadsetConfig, pkg: string): Promise<void>;
  install(h: HeadsetConfig, apkPath: string): Promise<void>;
  push(h: HeadsetConfig, localPath: string, remoteDir: string): Promise<void>;
  volume(h: HeadsetConfig, dir: 'up' | 'down' | 'mute'): Promise<void>;
  keepAwake(h: HeadsetConfig, on: boolean): Promise<void>;
  reboot(h: HeadsetConfig): Promise<void>;
  listUsb(): Promise<UsbDevice[]>;
  /** Passe un casque branché en USB en ADB Wi-Fi ; renvoie « ip:5555 ». */
  enableWifi(serial: string): Promise<string>;
}

const offline = (error: string): ProbeResult => ({
  online: false,
  battery: null,
  charging: null,
  batteryTempC: null,
  maxTempC: null,
  wifiRssi: null,
  wifiSsid: null,
  foregroundApp: null,
  worn: null,
  model: null,
  error,
});

export class AdbDriver implements Driver {
  readonly kind = 'adb' as const;
  constructor(private adbPath = 'adb') {}

  private async shell(h: HeadsetConfig, cmd: string, timeoutMs = 15_000) {
    const r = await runAdb(this.adbPath, ['-s', h.address, 'shell', cmd], timeoutMs);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `adb a échoué (${r.code})`);
    return r.stdout;
  }

  async connect(h: HeadsetConfig) {
    if (!h.address.includes(':')) return true; // casque USB : rien à faire
    const r = await runAdb(this.adbPath, ['connect', h.address], 6_000);
    return /connected to|already connected/i.test(r.stdout);
  }

  async probe(h: HeadsetConfig): Promise<ProbeResult> {
    const r = await runAdb(this.adbPath, ['-s', h.address, 'shell', PROBE_SCRIPT], 8_000);
    if (r.code !== 0 || !r.stdout.includes('@@REGIE:')) return offline((r.stderr || 'injoignable').trim().split('\n')[0]);
    const s = splitSections(r.stdout);
    const bat = parseBattery(s.battery);
    const wifi = parseWifi(s.wifi);
    return {
      online: true,
      battery: bat.level,
      charging: bat.charging,
      batteryTempC: bat.tempC,
      maxTempC: parseThermal(s.thermal),
      wifiRssi: wifi.rssi,
      wifiSsid: wifi.ssid,
      foregroundApp: parseForeground(s.activity),
      worn: parseWorn(s.prox),
      model: s.model?.trim() || null,
      error: null,
    };
  }

  async listPackages(h: HeadsetConfig) {
    return parsePackages(await this.shell(h, 'pm list packages -3'));
  }

  async launch(h: HeadsetConfig, pkg: string) {
    if (!isSafePackage(pkg)) throw new Error(`Nom de paquet invalide : ${pkg}`);
    const resolved = parseResolvedActivity(await this.shell(h, `cmd package resolve-activity --brief ${pkg}`).catch(() => ''));
    if (resolved) {
      const out = await this.shell(h, `am start -n ${resolved}`);
      if (/Error/i.test(out)) throw new Error(out.trim());
      return;
    }
    // Repli : certaines apps VR ne déclarent pas la catégorie LAUNCHER standard.
    const out = await this.shell(h, `monkey -p ${pkg} 1`);
    if (/No activities found|aborted/i.test(out)) throw new Error(`Impossible de lancer ${pkg}`);
  }

  async stop(h: HeadsetConfig, pkg: string) {
    if (!isSafePackage(pkg)) throw new Error(`Nom de paquet invalide : ${pkg}`);
    await this.shell(h, `am force-stop ${pkg}`);
  }

  async install(h: HeadsetConfig, apkPath: string) {
    const r = await runAdb(this.adbPath, ['-s', h.address, 'install', '-r', '-g', apkPath], 15 * 60_000);
    if (r.code !== 0 || !/Success/.test(r.stdout)) throw new Error((r.stdout + r.stderr).trim().split('\n').at(-1) || 'échec');
  }

  async push(h: HeadsetConfig, localPath: string, remoteDir: string) {
    const dir = remoteDir.replace(/\/+$/, '');
    await this.shell(h, `mkdir -p '${dir.replace(/'/g, '')}'`);
    const r = await runAdb(this.adbPath, ['-s', h.address, 'push', localPath, `${dir}/${basename(localPath)}`], 60 * 60_000);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').at(-1) || 'échec');
    // Signale le fichier au système pour qu'il apparaisse dans les lecteurs.
    await this.shell(h, `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${dir}/${basename(localPath).replace(/'/g, '')}'`).catch(() => {});
  }

  async volume(h: HeadsetConfig, dir: 'up' | 'down' | 'mute') {
    const key = { up: 'KEYCODE_VOLUME_UP', down: 'KEYCODE_VOLUME_DOWN', mute: 'KEYCODE_VOLUME_MUTE' }[dir];
    await this.shell(h, `input keyevent ${key}`);
  }

  async keepAwake(h: HeadsetConfig, on: boolean) {
    // Simule un casque porté pour éviter la mise en veille ; se réinitialise au redémarrage.
    await this.shell(h, `am broadcast -a com.oculus.vrpowermanager.${on ? 'prox_close' : 'automation_disable'}`);
  }

  async reboot(h: HeadsetConfig) {
    await runAdb(this.adbPath, ['-s', h.address, 'reboot'], 10_000);
  }

  async listUsb(): Promise<UsbDevice[]> {
    const r = await runAdb(this.adbPath, ['devices'], 5_000);
    const usb = parseDevices(r.stdout).filter((d) => d.state === 'device' && !d.serial.includes(':'));
    return Promise.all(
      usb.map(async (d) => {
        const m = await runAdb(this.adbPath, ['-s', d.serial, 'shell', 'getprop ro.product.model'], 5_000);
        return { serial: d.serial, model: m.stdout.trim() || null };
      }),
    );
  }

  async enableWifi(serial: string) {
    const ipOut = await runAdb(this.adbPath, ['-s', serial, 'shell', 'ip -f inet addr show wlan0'], 5_000);
    const ip = parseWlanIp(ipOut.stdout);
    if (!ip) throw new Error('Le casque n’a pas d’adresse Wi-Fi : est-il connecté au réseau de la régie ?');
    const t = await runAdb(this.adbPath, ['-s', serial, 'tcpip', '5555'], 10_000);
    if (t.code !== 0) throw new Error(t.stderr.trim() || 'adb tcpip a échoué');
    await new Promise((r) => setTimeout(r, 2_000));
    const address = `${ip}:5555`;
    const c = await runAdb(this.adbPath, ['connect', address], 6_000);
    if (!/connected/i.test(c.stdout)) throw new Error(`Connexion à ${address} impossible`);
    return address;
  }
}

/** Flotte simulée : sert aux démos, aux tests et au développement du tableau de bord sans casque. */
export class SimDriver implements Driver {
  readonly kind = 'sim' as const;
  private state = new Map<string, { battery: number; charging: boolean; temp: number; fg: string | null; worn: boolean; apps: Set<string>; files: string[] }>();
  constructor(private failRate = 0) {}

  static readonly DEFAULT_APPS = ['com.festival.player360', 'com.studio.forestexperience', 'com.studio.oceandive'];

  private s(h: HeadsetConfig) {
    let st = this.state.get(h.id);
    if (!st) {
      const n = Number(h.id.replace(/\D/g, '')) || 1;
      st = {
        battery: 40 + ((n * 37) % 60),
        charging: n % 7 === 0,
        temp: 30 + (n % 5),
        fg: null,
        worn: false,
        apps: new Set(SimDriver.DEFAULT_APPS),
        files: [],
      };
      this.state.set(h.id, st);
    }
    return st;
  }

  async connect() {
    return true;
  }

  async probe(h: HeadsetConfig): Promise<ProbeResult> {
    const st = this.s(h);
    if (Math.random() < this.failRate) return offline('simulation : hors ligne');
    st.battery = Math.max(0, Math.min(100, st.battery + (st.charging ? 1 : st.fg ? -0.4 : -0.1)));
    st.temp = Math.max(28, Math.min(48, st.temp + (st.fg ? 0.3 : -0.2) + (Math.random() - 0.5)));
    const n = Number(h.id.replace(/\D/g, '')) || 1;
    return {
      online: true,
      battery: Math.round(st.battery),
      charging: st.charging,
      batteryTempC: Math.round(st.temp * 10) / 10,
      maxTempC: Math.round((st.temp + 6) * 10) / 10,
      wifiRssi: -40 - ((n * 3) % 35) - Math.round(Math.random() * 4),
      wifiSsid: 'REGIE-XR',
      foregroundApp: st.fg,
      worn: st.worn,
      model: n % 3 === 0 ? 'Quest 2' : 'Quest 3',
      error: null,
    };
  }

  async listPackages(h: HeadsetConfig) {
    return [...this.s(h).apps].sort();
  }

  async launch(h: HeadsetConfig, pkg: string) {
    const st = this.s(h);
    if (!st.apps.has(pkg)) throw new Error(`${pkg} n’est pas installée`);
    st.fg = pkg;
    st.worn = true;
  }

  async stop(h: HeadsetConfig, pkg: string) {
    const st = this.s(h);
    if (st.fg === pkg) {
      st.fg = null;
      st.worn = false;
    }
  }

  async install(h: HeadsetConfig, apkPath: string) {
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    this.s(h).apps.add(`com.sim.${basename(apkPath).replace(/\.apk$/i, '').replace(/[^A-Za-z0-9_]/g, '_').toLowerCase()}`);
  }

  async push(h: HeadsetConfig, localPath: string) {
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    this.s(h).files.push(basename(localPath));
  }

  async volume() {}
  async keepAwake() {}
  async reboot(h: HeadsetConfig) {
    this.s(h).fg = null;
  }
  async listUsb() {
    return [];
  }
  async enableWifi(): Promise<string> {
    throw new Error('Indisponible en simulation');
  }
}
