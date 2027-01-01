import { LIBRARY_BASE, OWNER, REPO, WORKFLOWS, addQueueUrl, libraryIndexUrl, statusUrl } from './config';
import type { AddQueueEntry, Library } from './types';

export async function fetchLibrary(): Promise<Library> {
  const res = await fetch(libraryIndexUrl(), { cache: 'no-store' });
  if (!res.ok) throw new Error(`Bibliothèque indisponible (${res.status})`);
  const data = (await res.json()) as Library;
  if (!data || !Array.isArray(data.songs)) throw new Error('Bibliothèque illisible');
  return data;
}

/** File d'ajouts (library/add-queue.json) : état de chaque lien traité par Actions. */
export async function fetchAddQueue(): Promise<AddQueueEntry[]> {
  try {
    const res = await fetch(addQueueUrl(), { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { entries?: unknown };
    if (!data || !Array.isArray(data.entries)) return [];
    return (data.entries as AddQueueEntry[]).filter((e) => e && typeof e === 'object' && typeof e.key === 'string');
  } catch {
    return [];
  }
}

export type BuildStatus = { status: string; message?: string; updatedAt?: string };

export async function fetchBuildStatus(songId: string): Promise<BuildStatus | null> {
  try {
    const res = await fetch(statusUrl(songId), { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as BuildStatus;
  } catch {
    return null;
  }
}

function ghHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };
}

function explain(status: number, fallback: string): string {
  if (status === 401) return 'Jeton GitHub refusé (401). Vérifie le jeton dans Réglages.';
  if (status === 403) return 'Jeton GitHub sans les droits nécessaires (403). Autorise « Actions : lecture et écriture ».';
  if (status === 404) return 'Dépôt ou workflow introuvable (404). Vérifie que le jeton donne accès à Actions sur ce dépôt.';
  if (status === 422) return 'GitHub a refusé la demande (422).';
  return `${fallback} (${status})`;
}

/** Déclenche la préparation d'une chanson (workflow add-song.yml). */
export async function dispatchAddSong(token: string, inputs: { id: string; title: string; artist: string; query: string }): Promise<void> {
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOWS.addSong}/dispatches`, {
    method: 'POST',
    headers: ghHeaders(token),
    body: JSON.stringify({ ref: 'main', inputs }),
  });
  if (res.status !== 204) {
    let msg = '';
    try {
      const j = (await res.json()) as { message?: string };
      msg = j.message || '';
    } catch {
      /* pas de corps */
    }
    throw new Error(explain(res.status, 'GitHub a refusé la demande' + (msg ? ` : ${msg}` : '')));
  }
}

/** Déclenche la réparation des paroles (workflow repair-lyrics.yml), sans réencoder l'audio. */
export async function dispatchRepairLyrics(token: string, inputs: { ids?: string; all?: string; autoAlign?: string; force?: string }): Promise<void> {
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOWS.repairLyrics}/dispatches`, {
    method: 'POST',
    headers: ghHeaders(token),
    body: JSON.stringify({
      ref: 'main',
      inputs: {
        ids: inputs.ids || '',
        all: inputs.all || 'false',
        auto_align: inputs.autoAlign || 'true',
        force: inputs.force || 'false',
      },
    }),
  });
  if (res.status !== 204) {
    let msg = '';
    try {
      const j = (await res.json()) as { message?: string };
      msg = j.message || '';
    } catch {
      /* pas de corps */
    }
    throw new Error(explain(res.status, 'GitHub a refusé la demande' + (msg ? ` : ${msg}` : '')));
  }
}

/** Vérifie qu'un jeton GitHub est valide et renvoie le compte associé. */
export async function checkToken(token: string): Promise<{ login: string }> {
  const res = await fetch('https://api.github.com/user', { headers: ghHeaders(token) });
  if (!res.ok) throw new Error(explain(res.status, 'Jeton invalide'));
  const j = (await res.json()) as { login: string };
  return { login: j.login };
}

/** Test facultatif : vérifie que la bibliothèque est accessible. */
export async function pingLibrary(): Promise<boolean> {
  try {
    const res = await fetch(`${LIBRARY_BASE}/index.json?t=${Date.now()}`, { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}
