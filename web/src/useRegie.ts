import { useEffect, useRef, useState } from 'react';
import type { AppEntry, Headset, JournalEntry, LibraryFile, Settings } from './types';

export interface RegieState {
  connected: boolean;
  driver: 'adb' | 'sim' | null;
  headsets: Record<string, Headset>;
  groups: string[];
  apps: AppEntry[];
  settings: Settings | null;
  journal: JournalEntry[];
  library: LibraryFile[];
}

/** Connexion temps réel au serveur de régie, avec reconnexion automatique. */
export function useRegie(): RegieState {
  const [state, setState] = useState<RegieState>({
    connected: false,
    driver: null,
    headsets: {},
    groups: [],
    apps: [],
    settings: null,
    journal: [],
    library: [],
  });
  const retry = useRef<number | undefined>(undefined);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    const open = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => {
        setState((s) => ({ ...s, connected: true }));
        fetch('/api/library')
          .then((r) => r.json())
          .then((library: LibraryFile[]) => setState((s) => ({ ...s, library })))
          .catch(() => {});
      };
      ws.onclose = () => {
        setState((s) => ({ ...s, connected: false }));
        if (!closed) retry.current = window.setTimeout(open, 2000);
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        setState((s) => {
          switch (msg.type) {
            case 'snapshot':
              return {
                ...s,
                driver: msg.driver,
                headsets: Object.fromEntries((msg.headsets as Headset[]).map((h) => [h.id, h])),
                groups: msg.groups,
                apps: msg.apps,
                settings: msg.settings,
                journal: msg.journal,
              };
            case 'headset':
              return { ...s, headsets: { ...s.headsets, [msg.headset.id]: msg.headset } };
            case 'removed': {
              const { [msg.id]: _gone, ...rest } = s.headsets;
              return { ...s, headsets: rest };
            }
            case 'journal':
              return { ...s, journal: [msg.entry, ...s.journal].slice(0, 300) };
            case 'config':
              return { ...s, groups: msg.groups, apps: msg.apps, settings: msg.settings };
            case 'library':
              return { ...s, library: msg.files };
            default:
              return s;
          }
        });
      };
    };
    open();
    return () => {
      closed = true;
      window.clearTimeout(retry.current);
      ws?.close();
    };
  }, []);

  return state;
}
