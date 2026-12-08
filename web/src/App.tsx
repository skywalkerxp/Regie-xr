import { useMemo, useState } from 'react';
import { api } from './api';
import { useRegie } from './useRegie';
import type { AppEntry, CommandResult, Headset, Settings } from './types';

type Filter = { kind: 'all' } | { kind: 'group'; name: string } | { kind: 'alerts' };

const fmtTime = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtSize = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} Go` : b > 1e6 ? `${(b / 1e6).toFixed(0)} Mo` : `${Math.max(1, Math.round(b / 1e3))} ko`);

function appLabel(apps: AppEntry[], pkg: string | null) {
  if (!pkg) return null;
  return apps.find((a) => a.packageName === pkg)?.label ?? pkg;
}

function alertsOf(h: Headset, s: Settings | null): string[] {
  const out: string[] = [];
  if (!h.status.online) return ['Hors ligne'];
  if (s && h.status.battery !== null && h.status.battery < s.lowBattery && !h.status.charging) out.push('Batterie faible');
  const t = Math.max(h.status.maxTempC ?? 0, h.status.batteryTempC ?? 0);
  if (s && t >= s.hotTempC) out.push('Surchauffe');
  if (h.status.wifiRssi !== null && h.status.wifiRssi < -75) out.push('Wi-Fi faible');
  if (h.job?.state === 'error') out.push('Échec de transfert');
  return out;
}

export function App() {
  const st = useRegie();
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [tab, setTab] = useState<'journal' | 'library' | 'setup'>('library');

  const all = useMemo(() => Object.values(st.headsets).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true })), [st.headsets]);
  const visible = useMemo(() => {
    if (filter.kind === 'group') return all.filter((h) => h.groups.includes(filter.name));
    if (filter.kind === 'alerts') return all.filter((h) => alertsOf(h, st.settings).length > 0);
    return all;
  }, [all, filter, st.settings]);

  const selectedIds = [...selected].filter((id) => st.headsets[id]);
  const targetIds = selectedIds.length ? selectedIds : visible.map((h) => h.id);
  const targetLabel = selectedIds.length
    ? `${selectedIds.length} casque${selectedIds.length > 1 ? 's' : ''} sélectionné${selectedIds.length > 1 ? 's' : ''}`
    : filter.kind === 'group'
      ? `groupe « ${filter.name} » (${visible.length})`
      : filter.kind === 'alerts'
        ? `casques en alerte (${visible.length})`
        : `toute la flotte (${visible.length})`;

  const notify = (text: string, ok = true) => {
    setToast({ text, ok });
    window.setTimeout(() => setToast(null), 5000);
  };
  const report = (what: string, res: CommandResult[]) => {
    const bad = res.filter((r) => !r.ok);
    if (!bad.length) notify(`${what} : ${res.length} casque${res.length > 1 ? 's' : ''} OK`);
    else notify(`${what} : ${bad.length} échec(s) — ${bad.map((b) => `${st.headsets[b.id]?.name ?? b.id} (${b.error})`).join(', ')}`, false);
  };
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try {
      const r = await fn();
      if (Array.isArray(r)) report(what, r as CommandResult[]);
      else notify(what);
    } catch (e) {
      notify(`${what} : ${(e as Error).message}`, false);
    }
  };

  const online = all.filter((h) => h.status.online).length;
  const playing = all.filter((h) => h.status.online && h.status.foregroundApp).length;
  const alerts = all.filter((h) => alertsOf(h, st.settings).length > 0).length;

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo">◎</span> Régie XR
          {st.driver === 'sim' && <span className="badge sim">Simulation</span>}
        </div>
        <div className="kpis">
          <Kpi label="En ligne" value={`${online}/${all.length}`} tone={online < all.length ? 'warn' : 'good'} />
          <Kpi label="App en cours" value={String(playing)} />
          <Kpi label="Alertes" value={String(alerts)} tone={alerts ? 'bad' : 'good'} onClick={() => setFilter({ kind: 'alerts' })} />
        </div>
        <div className={`conn ${st.connected ? 'on' : 'off'}`}>{st.connected ? 'Serveur connecté' : 'Serveur injoignable…'}</div>
      </header>

      <aside className="side">
        <h3>Vue</h3>
        <FilterBtn active={filter.kind === 'all'} onClick={() => setFilter({ kind: 'all' })} label="Toute la flotte" count={all.length} />
        <FilterBtn active={filter.kind === 'alerts'} onClick={() => setFilter({ kind: 'alerts' })} label="En alerte" count={alerts} />
        <h3>Groupes</h3>
        {st.groups.length === 0 && <p className="muted small">Aucun groupe. Sélectionnez des casques puis « Ajouter au groupe ».</p>}
        {st.groups.map((g) => (
          <div className="group-row" key={g}>
            <FilterBtn
              active={filter.kind === 'group' && filter.name === g}
              onClick={() => setFilter({ kind: 'group', name: g })}
              label={g}
              count={all.filter((h) => h.groups.includes(g)).length}
            />
            <button
              className="icon"
              title={`Supprimer le groupe ${g}`}
              onClick={() => {
                if (confirm(`Supprimer le groupe « ${g} » ? Les casques ne sont pas supprimés.`)) {
                  if (filter.kind === 'group' && filter.name === g) setFilter({ kind: 'all' });
                  void run(`Groupe ${g} supprimé`, () => api.deleteGroup(g));
                }
              }}
            >
              ×
            </button>
          </div>
        ))}
      </aside>

      <main className="main">
        <ActionBar
          headsets={st.headsets}
          targetIds={targetIds}
          targetLabel={targetLabel}
          apps={st.apps}
          groups={st.groups}
          hasSelection={selectedIds.length > 0}
          onClearSelection={() => setSelected(new Set())}
          onSelectVisible={() => setSelected(new Set(visible.map((h) => h.id)))}
          run={run}
        />
        {all.length === 0 ? (
          <div className="empty">
            <h2>Aucun casque enregistré</h2>
            <p>Ajoutez vos casques dans l’onglet « Installation » en bas de page : par adresse IP, ou en les branchant en USB.</p>
          </div>
        ) : (
          <div className="grid">
            {visible.map((h) => (
              <Tile key={h.id} h={h} apps={st.apps} settings={st.settings} selected={selected.has(h.id)} onToggle={() => toggle(h.id)} />
            ))}
          </div>
        )}

        <section className="panel">
          <nav className="tabs">
            <button className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')}>
              Bibliothèque
            </button>
            <button className={tab === 'journal' ? 'on' : ''} onClick={() => setTab('journal')}>
              Journal
            </button>
            <button className={tab === 'setup' ? 'on' : ''} onClick={() => setTab('setup')}>
              Installation
            </button>
          </nav>
          {tab === 'library' && <Library st={st} targetIds={targetIds} targetLabel={targetLabel} run={run} />}
          {tab === 'journal' && <Journal st={st} />}
          {tab === 'setup' && <Setup st={st} run={run} />}
        </section>
      </main>

      {toast && <div className={`toast ${toast.ok ? 'ok' : 'bad'}`}>{toast.text}</div>}
    </div>
  );
}

function Kpi({ label, value, tone, onClick }: { label: string; value: string; tone?: 'good' | 'warn' | 'bad'; onClick?: () => void }) {
  return (
    <button className={`kpi ${tone ?? ''}`} onClick={onClick} disabled={!onClick}>
      <span className="kpi-value">{value}</span>
      <span className="kpi-label">{label}</span>
    </button>
  );
}

function FilterBtn({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button className={`filter ${active ? 'on' : ''}`} onClick={onClick}>
      <span>{label}</span>
      <span className="count">{count}</span>
    </button>
  );
}

function ActionBar(props: {
  headsets: Record<string, Headset>;
  targetIds: string[];
  targetLabel: string;
  apps: AppEntry[];
  groups: string[];
  hasSelection: boolean;
  onClearSelection: () => void;
  onSelectVisible: () => void;
  run: (what: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const { headsets, targetIds, targetLabel, apps, run } = props;
  const [pkg, setPkg] = useState('');
  const [group, setGroup] = useState('');
  const [confirmReboot, setConfirmReboot] = useState(false);
  const target = { ids: targetIds };

  // Apps installées sur au moins un casque ciblé, avec le nombre de casques qui l'ont.
  const available = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of targetIds) for (const p of headsets[id]?.installedApps ?? []) counts.set(p, (counts.get(p) ?? 0) + 1);
    for (const a of apps) if (!counts.has(a.packageName)) counts.set(a.packageName, 0);
    return [...counts.entries()]
      .map(([p, n]) => ({ pkg: p, n, label: appLabel(apps, p)!, known: apps.some((a) => a.packageName === p) }))
      .sort((a, b) => Number(b.known) - Number(a.known) || a.label.localeCompare(b.label, 'fr'));
  }, [headsets, targetIds, apps]);

  const chosen = pkg || available[0]?.pkg || '';
  const disabled = targetIds.length === 0;

  return (
    <div className="actionbar">
      <div className="target">
        Cible : <strong>{targetLabel}</strong>
        {props.hasSelection ? (
          <button className="link" onClick={props.onClearSelection}>
            tout désélectionner
          </button>
        ) : (
          <button className="link" onClick={props.onSelectVisible}>
            tout sélectionner
          </button>
        )}
      </div>
      <div className="row">
        <select value={chosen} onChange={(e) => setPkg(e.target.value)} disabled={disabled}>
          {available.length === 0 && <option value="">Aucune app détectée</option>}
          {available.map((a) => (
            <option key={a.pkg} value={a.pkg}>
              {a.label} {a.n < targetIds.length ? `(installée sur ${a.n}/${targetIds.length})` : ''}
            </option>
          ))}
        </select>
        <button className="primary" disabled={disabled || !chosen} onClick={() => run(`Lancer ${appLabel(apps, chosen)}`, () => api.command('launch', target, chosen))}>
          ▶ Lancer
        </button>
        <button disabled={disabled} onClick={() => run('Arrêter l’app en cours', () => api.command('stop', target))}>
          ■ Arrêter
        </button>
        <span className="sep" />
        <button disabled={disabled} title="Baisser le volume" onClick={() => run('Volume −', () => api.command('volume', target, 'down'))}>
          🔉
        </button>
        <button disabled={disabled} title="Monter le volume" onClick={() => run('Volume +', () => api.command('volume', target, 'up'))}>
          🔊
        </button>
        <button disabled={disabled} title="Couper le son" onClick={() => run('Son coupé', () => api.command('volume', target, 'mute'))}>
          🔇
        </button>
        <span className="sep" />
        <button
          disabled={disabled || !chosen}
          title="Relance automatiquement l’app si elle est quittée"
          onClick={() => run(`Verrouillé sur ${appLabel(apps, chosen)}`, () => api.lock(targetIds, chosen))}
        >
          🔒 Verrouiller
        </button>
        <button disabled={disabled} onClick={() => run('Verrouillage retiré', () => api.lock(targetIds, null))}>
          🔓
        </button>
        <button disabled={disabled} title="Empêche la mise en veille quand le casque est posé" onClick={() => run('Garder éveillé', () => api.command('keepAwake', target, 'on'))}>
          ☀ Éveillé
        </button>
        {confirmReboot ? (
          <>
            <button className="danger" onClick={() => { setConfirmReboot(false); void run('Redémarrage', () => api.command('reboot', target)); }}>
              Confirmer ({targetIds.length})
            </button>
            <button onClick={() => setConfirmReboot(false)}>Annuler</button>
          </>
        ) : (
          <button disabled={disabled} onClick={() => setConfirmReboot(true)} title="Attention : ADB Wi-Fi peut nécessiter un rebranchement USB après redémarrage">
            ⟳ Redémarrer
          </button>
        )}
      </div>
      <div className="row">
        <input list="groups" placeholder="Nom du groupe (ex. Salle A)" value={group} onChange={(e) => setGroup(e.target.value)} />
        <datalist id="groups">
          {props.groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
        <button disabled={disabled || !group.trim()} onClick={() => run(`Ajouté au groupe ${group}`, () => api.setGroup(group.trim(), targetIds, true))}>
          + Ajouter au groupe
        </button>
        <button disabled={disabled || !group.trim()} onClick={() => run(`Retiré du groupe ${group}`, () => api.setGroup(group.trim(), targetIds, false))}>
          − Retirer du groupe
        </button>
      </div>
    </div>
  );
}

function Tile({ h, apps, settings, selected, onToggle }: { h: Headset; apps: AppEntry[]; settings: Settings | null; selected: boolean; onToggle: () => void }) {
  const s = h.status;
  const alerts = alertsOf(h, settings);
  const temp = Math.max(s.maxTempC ?? 0, s.batteryTempC ?? 0) || null;
  const bars = s.wifiRssi === null ? 0 : s.wifiRssi > -55 ? 4 : s.wifiRssi > -65 ? 3 : s.wifiRssi > -75 ? 2 : 1;
  const batTone = s.battery === null ? '' : settings && s.battery < settings.lowBattery ? 'bad' : s.battery < 40 ? 'warn' : 'good';
  return (
    <button className={`tile ${selected ? 'sel' : ''} ${s.online ? '' : 'off'} ${alerts.length ? 'alert' : ''}`} onClick={onToggle}>
      <div className="tile-head">
        <span className={`dot ${s.online ? 'on' : 'off'}`} />
        <span className="tile-name">{h.name}</span>
        <span className="muted small">{s.model ?? ''}</span>
        {h.lockedApp && <span title={`Verrouillé sur ${appLabel(apps, h.lockedApp)}`}>🔒</span>}
      </div>
      <div className="battery">
        <div className={`fill ${batTone}`} style={{ width: `${s.battery ?? 0}%` }} />
        <span>{s.battery === null ? '—' : `${s.battery} %`}{s.charging ? ' ⚡' : ''}</span>
      </div>
      <div className="metrics">
        <span title="Température max relevée" className={settings && temp && temp >= settings.hotTempC ? 'bad' : ''}>
          🌡 {temp ? `${temp.toFixed(0)} °C` : '—'}
        </span>
        <span title={s.wifiRssi === null ? 'Signal inconnu' : `${s.wifiRssi} dBm`} className={`wifi b${bars}`}>
          <i /><i /><i /><i /> {s.wifiRssi ?? '—'}
        </span>
        <span title="Casque porté ?">{s.worn === null ? '👤 ?' : s.worn ? '👤 porté' : '👤 posé'}</span>
      </div>
      <div className="app-now" title={s.foregroundApp ?? ''}>
        {s.online ? (s.foregroundApp ? `▶ ${appLabel(apps, s.foregroundApp)}` : 'Menu / accueil') : s.lastSeen ? `Vu à ${fmtTime(s.lastSeen)}` : 'Jamais vu'}
      </div>
      {h.job && (
        <div className={`job ${h.job.state}`} title={h.job.message ?? ''}>
          {h.job.kind === 'install' ? 'Installation' : 'Envoi'} {h.job.label} :{' '}
          {{ queued: 'en attente', running: 'en cours…', done: 'terminé', error: 'échec' }[h.job.state]}
        </div>
      )}
      {alerts.length > 0 && <div className="alerts">{alerts.join(' · ')}</div>}
      {h.groups.length > 0 && (
        <div className="chips">
          {h.groups.map((g) => (
            <span key={g} className="chip">{g}</span>
          ))}
        </div>
      )}
    </button>
  );
}

function Library({ st, targetIds, targetLabel, run }: { st: ReturnType<typeof useRegie>; targetIds: string[]; targetLabel: string; run: (w: string, f: () => Promise<unknown>) => Promise<void> }) {
  const [pct, setPct] = useState<number | null>(null);
  const jobs = Object.values(st.headsets).filter((h) => h.job);
  return (
    <div className="library">
      <div className="row">
        <label className="upload">
          {pct === null ? '⬆ Ajouter des fichiers (APK, vidéos, images)' : `Envoi vers la régie… ${pct} %`}
          <input
            type="file"
            multiple
            hidden
            onChange={async (e) => {
              const files = e.target.files;
              if (!files?.length) return;
              setPct(0);
              await run(`${files.length} fichier(s) ajouté(s) à la bibliothèque`, () => api.upload(files, setPct));
              setPct(null);
              e.target.value = '';
            }}
          />
        </label>
        <span className="muted small">Les APK sont installés, les autres fichiers copiés dans {st.settings?.remoteMediaDir}.</span>
        {jobs.length > 0 && (
          <button className="link" onClick={() => api.clearJobs(jobs.map((h) => h.id))}>
            effacer les transferts terminés
          </button>
        )}
      </div>
      {st.library.length === 0 ? (
        <p className="muted">Bibliothèque vide.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Fichier</th>
              <th>Type</th>
              <th>Taille</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {st.library.map((f) => (
              <tr key={f.name}>
                <td>{f.name}</td>
                <td>{f.kind === 'apk' ? 'Application' : 'Média'}</td>
                <td>{fmtSize(f.size)}</td>
                <td className="right">
                  <button className="primary" disabled={!targetIds.length} onClick={() => run(`${f.kind === 'apk' ? 'Installation' : 'Envoi'} de ${f.name} lancé`, () => api.job(f.name, { ids: targetIds }))}>
                    {f.kind === 'apk' ? 'Installer' : 'Envoyer'} sur {targetLabel}
                  </button>
                  <button className="icon" title="Retirer de la bibliothèque" onClick={() => confirm(`Supprimer ${f.name} de la bibliothèque ?`) && run('Fichier supprimé', () => api.deleteFile(f.name))}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Journal({ st }: { st: ReturnType<typeof useRegie> }) {
  const name = (id: string) => st.headsets[id]?.name ?? id;
  return (
    <div className="journal">
      <div className="row">
        <a href="/api/journal.csv" className="button">⬇ Exporter en CSV</a>
      </div>
      <table>
        <tbody>
          {st.journal.map((e, i) => (
            <tr key={`${e.at}-${i}`} className={e.ok ? '' : 'bad'}>
              <td className="muted nowrap">{fmtTime(e.at)}</td>
              <td>{e.action}</td>
              <td className="muted">{e.targets.length > 3 ? `${e.targets.length} casques` : e.targets.map(name).join(', ')}</td>
              <td className="small">{e.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Setup({ st, run }: { st: ReturnType<typeof useRegie>; run: (w: string, f: () => Promise<unknown>) => Promise<void> }) {
  const [name, setName] = useState('');
  const [addr, setAddr] = useState('');
  const [usb, setUsb] = useState<{ serial: string; model: string | null }[] | null>(null);
  const [usbName, setUsbName] = useState<Record<string, string>>({});
  const [pkgLabel, setPkgLabel] = useState({ pkg: '', label: '' });
  const allPkgs = useMemo(() => [...new Set(Object.values(st.headsets).flatMap((h) => h.installedApps))].sort(), [st.headsets]);

  return (
    <div className="setup">
      <div className="card">
        <h4>Ajouter un casque par adresse IP</h4>
        <p className="muted small">Le casque doit déjà avoir ADB Wi-Fi activé (port 5555).</p>
        <div className="row">
          <input placeholder="Nom (ex. Casque 07)" value={name} onChange={(e) => setName(e.target.value)} />
          <input placeholder="Adresse (ex. 192.168.50.107:5555)" value={addr} onChange={(e) => setAddr(e.target.value)} />
          <button
            className="primary"
            disabled={!name.trim() || !addr.trim()}
            onClick={() => {
              const a = addr.includes(':') || !/^\d+\.\d+\.\d+\.\d+$/.test(addr.trim()) ? addr.trim() : `${addr.trim()}:5555`;
              void run(`${name} ajouté`, () => api.addHeadset(name.trim(), a, [])).then(() => { setName(''); setAddr(''); });
            }}
          >
            Ajouter
          </button>
        </div>
      </div>

      <div className="card">
        <h4>Ajouter un casque branché en USB</h4>
        <p className="muted small">Branchez le casque, acceptez « Autoriser le débogage USB » dans le casque, puis rechargez la liste. La régie active ADB Wi-Fi et l’enregistre. À refaire après chaque redémarrage du casque.</p>
        <button onClick={() => api.usb().then(setUsb).catch(() => setUsb([]))}>↻ Chercher les casques USB</button>
        {usb && usb.length === 0 && <p className="muted small">Aucun casque USB autorisé détecté.</p>}
        {usb?.map((d) => (
          <div className="row" key={d.serial}>
            <span className="nowrap">{d.model ?? 'Quest'} · {d.serial}</span>
            <input placeholder="Nom (ex. Casque 07)" value={usbName[d.serial] ?? ''} onChange={(e) => setUsbName({ ...usbName, [d.serial]: e.target.value })} />
            <button className="primary" onClick={() => run('Casque passé en Wi-Fi', () => api.adopt(d.serial, usbName[d.serial] ?? ''))}>
              Activer le Wi-Fi et enregistrer
            </button>
          </div>
        ))}
      </div>

      <div className="card">
        <h4>Nommer les applications</h4>
        <p className="muted small">Donnez un nom lisible aux paquets Android, il s’affichera partout dans la régie.</p>
        <div className="row">
          <select value={pkgLabel.pkg} onChange={(e) => setPkgLabel({ pkg: e.target.value, label: st.apps.find((a) => a.packageName === e.target.value)?.label ?? '' })}>
            <option value="">Choisir un paquet…</option>
            {allPkgs.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <input placeholder="Nom affiché" value={pkgLabel.label} onChange={(e) => setPkgLabel({ ...pkgLabel, label: e.target.value })} />
          <button disabled={!pkgLabel.pkg} onClick={() => run('Nom enregistré', () => api.setAppLabel(pkgLabel.pkg, pkgLabel.label))}>Enregistrer</button>
        </div>
      </div>

      <div className="card">
        <h4>Casques enregistrés</h4>
        <table>
          <tbody>
            {Object.values(st.headsets)
              .sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }))
              .map((h) => (
                <tr key={h.id}>
                  <td>{h.name}</td>
                  <td className="muted">{h.address}</td>
                  <td className="right">
                    <button
                      className="link"
                      onClick={() => {
                        const n = prompt('Nouveau nom', h.name);
                        if (n?.trim()) void run('Casque renommé', () => api.editHeadset(h.id, { name: n.trim() }));
                      }}
                    >
                      renommer
                    </button>
                    <button className="link danger-text" onClick={() => confirm(`Retirer ${h.name} de la régie ?`) && run(`${h.name} retiré`, () => api.removeHeadset(h.id))}>
                      retirer
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {st.settings && (
        <div className="card">
          <h4>Réglages</h4>
          <div className="row">
            <label>Relevé toutes les <input type="number" min={2} max={60} defaultValue={st.settings.pollMs / 1000} onBlur={(e) => run('Réglage enregistré', () => api.settings({ pollMs: Number(e.target.value) * 1000 }))} /> s</label>
            <label>Alerte batterie sous <input type="number" min={5} max={80} defaultValue={st.settings.lowBattery} onBlur={(e) => run('Réglage enregistré', () => api.settings({ lowBattery: Number(e.target.value) }))} /> %</label>
            <label>Alerte chaleur dès <input type="number" min={30} max={70} defaultValue={st.settings.hotTempC} onBlur={(e) => run('Réglage enregistré', () => api.settings({ hotTempC: Number(e.target.value) }))} /> °C</label>
          </div>
        </div>
      )}
    </div>
  );
}
