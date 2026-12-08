import type { CommandResult, Target } from './types';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Erreur ${res.status}`);
  return data as T;
}

export const api = {
  command: (command: string, target: Target, arg?: string) => call<CommandResult[]>('POST', '/api/command', { command, target, arg }),
  addHeadset: (name: string, address: string, groups: string[]) => call('POST', '/api/headsets', { name, address, groups }),
  editHeadset: (id: string, patch: { name?: string; address?: string }) => call('PATCH', `/api/headsets/${encodeURIComponent(id)}`, patch),
  removeHeadset: (id: string) => call('DELETE', `/api/headsets/${encodeURIComponent(id)}`),
  usb: () => call<{ serial: string; model: string | null }[]>('GET', '/api/usb'),
  adopt: (serial: string, name: string) => call('POST', `/api/usb/${encodeURIComponent(serial)}/adopt`, { name }),
  setGroup: (name: string, ids: string[], member: boolean) => call('POST', '/api/groups', { name, ids, member }),
  deleteGroup: (name: string) => call('DELETE', `/api/groups/${encodeURIComponent(name)}`),
  lock: (ids: string[], pkg: string | null) => call('POST', '/api/lock', { ids, pkg }),
  setAppLabel: (packageName: string, label: string) => call('PUT', '/api/apps', { packageName, label }),
  settings: (patch: Record<string, unknown>) => call('PATCH', '/api/settings', patch),
  library: () => call<{ name: string; size: number; kind: 'apk' | 'media' }[]>('GET', '/api/library'),
  deleteFile: (name: string) => call('DELETE', `/api/library/${encodeURIComponent(name)}`),
  job: (file: string, target: Target) => call<{ jobId: string; kind: string }>('POST', '/api/jobs', { file, target }),
  clearJobs: (ids: string[]) => call('POST', '/api/jobs/clear', { ids }),
  upload: (files: FileList, onProgress: (pct: number) => void) =>
    new Promise<void>((resolve, reject) => {
      const form = new FormData();
      for (const f of Array.from(files)) form.append('file', f, f.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/library');
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(xhr.responseText)));
      xhr.onerror = () => reject(new Error('Envoi interrompu'));
      xhr.send(form);
    }),
};
