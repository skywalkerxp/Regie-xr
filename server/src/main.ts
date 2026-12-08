import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import { AdbDriver, SimDriver } from './drivers.ts';
import { Fleet } from './fleet.ts';
import { Store } from './store.ts';
import { buildServer } from './http.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const simCount = Number(process.env.REGIE_SIM ?? 0);
const dataDir = resolve(process.env.REGIE_DATA ?? join(root, simCount ? 'data-sim' : 'data'));
const port = Number(process.env.PORT ?? 8080);

const store = new Store(dataDir);
const driver = simCount ? new SimDriver() : new AdbDriver(process.env.ADB_PATH ?? 'adb');
const fleet = new Fleet(driver, store);

if (simCount && fleet.list().length === 0) {
  for (let i = 1; i <= simCount; i++) {
    const id = `Q${String(i).padStart(2, '0')}`;
    fleet.upsert({ id, name: `Casque ${String(i).padStart(2, '0')}`, address: `192.168.50.${100 + i}:5555`, groups: [i <= Math.ceil(simCount / 2) ? 'Salle A' : 'Salle B'] });
  }
  store.config.apps = [
    { packageName: 'com.festival.player360', label: 'Lecteur 360° (démo)' },
    { packageName: 'com.studio.forestexperience', label: 'Forêt (démo)' },
    { packageName: 'com.studio.oceandive', label: 'Plongée (démo)' },
  ];
  store.save();
}

const app = await buildServer(fleet, { webDir: join(root, 'web/dist') });
await app.listen({ host: '0.0.0.0', port });
fleet.start();

const ips = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === 'IPv4' && !n.internal)
  .map((n) => n!.address);
console.log(`\nRégie XR prête (${driver.kind === 'sim' ? `simulation de ${simCount} casques` : 'ADB'}) — données : ${dataDir}`);
console.log(`  Sur ce PC :      http://localhost:${port}`);
for (const ip of ips) console.log(`  Sur le réseau :  http://${ip}:${port}`);

const shutdown = async () => {
  fleet.stopPolling();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
