import { lyricsUrl } from './config';
import type { PreparedLyrics, RawLyrics, TimedLine, TimedWord } from './types';

const VOWEL_GROUPS = /[aeiouyàâäéèêëîïoôöùûüÿœ]+/gi;

/** Poids approximatif d'un mot (nombre de groupes de voyelles) pour répartir le temps. */
function wordWeight(word: string): number {
  const groups = word.match(VOWEL_GROUPS);
  return Math.max(1, groups ? groups.length : 1) + Math.min(word.length, 12) * 0.08;
}

/** Estime le timing de chaque mot à partir des bornes de la ligne (quand aucune source mot-à-mot n'existe). */
export function estimateWords(text: string, start: number, end: number): TimedWord[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const weights = tokens.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  const lineDuration = Math.max(0.4, end - start);
  // On garde une petite respiration en fin de ligne
  const usable = lineDuration * 0.94;
  let cursor = start;
  const words: TimedWord[] = [];
  tokens.forEach((tok, i) => {
    const d = (weights[i] / total) * usable;
    words.push({ text: tok, start: round(cursor), end: round(cursor + d) });
    cursor += d;
  });
  return words;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

const SYMBOL_ONLY_LINE = /^[\s♪♫♩♬🎵🎶·…\-–—]+$/u;

export function prepareLyrics(raw: RawLyrics | null | undefined): PreparedLyrics {
  const lines = raw?.lines && Array.isArray(raw.lines) ? raw.lines : [];
  // Les lignes qui ne contiennent qu'un symbole musical (♪, ♫…) ne sont pas du texte chanté :
  // on les retire, les blancs entre les vraies lignes suffisent à déclencher l'interlude.
  const timed = lines.filter(
    (l) => typeof l.start === 'number' && isFinite(l.start) && !(l.text && SYMBOL_ONLY_LINE.test(l.text.trim())),
  );
  if (timed.length) {
    const sorted = [...timed].sort((a, b) => a.start - b.start);
    const out: TimedLine[] = sorted.map((ln, i) => {
      const text = (ln.text || '').trim();
      const start = Math.max(0, ln.start);
      const nextStart = i + 1 < sorted.length ? Math.max(sorted[i + 1].start, start + 0.3) : start + 5;
      let end = typeof ln.end === 'number' && isFinite(ln.end) && ln.end > start ? ln.end : nextStart;
      if (i + 1 < sorted.length) end = Math.min(end, nextStart);
      let words: TimedWord[] = [];
      if (ln.words && ln.words.length) {
        const clean = ln.words
          .filter((w) => w && typeof w.text === 'string' && w.text.trim().length > 0)
          .map((w) => ({ text: w.text.trim(), start: Math.max(0, w.start), end: w.end ?? 0 }));
        clean.forEach((w, j) => {
          const nxt = j + 1 < clean.length ? clean[j + 1].start : end;
          if (!w.end || w.end <= w.start) w.end = Math.max(w.start + 0.18, nxt);
        });
        words = clean;
      }
      if (!words.length && text) words = estimateWords(text, start, end);
      return { text: text || '♪', start, end, words };
    });
    return { mode: 'synced', lines: out, plainLines: [], hasWordSync: !!raw?.hasWordSync };
  }
  const plain = (raw?.plain || '').trim();
  if (plain) {
    const plainLines = plain
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return { mode: 'plain', lines: [], plainLines, hasWordSync: false };
  }
  return { mode: 'none', lines: [], plainLines: [], hasWordSync: false };
}

/** Index de la dernière ligne commencée à l'instant t (-1 avant la première). */
export function activeLineIndex(lines: TimedLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

const cache = new Map<string, Promise<PreparedLyrics>>();

export function loadLyrics(songId: string, version?: string): Promise<PreparedLyrics> {
  // La version (date d'ajout de la chanson dans la bibliothèque) change quand une
  // chanson est reconstruite : on ne réutilise jamais les paroles d'une ancienne version.
  const key = version ? `${songId}:${version}` : songId;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = version ? `${lyricsUrl(songId)}?v=${encodeURIComponent(version)}` : lyricsUrl(songId);
  const p = fetch(url, { cache: 'no-cache' })
    .then(async (r) => {
      if (!r.ok) return prepareLyrics(null);
      const raw = (await r.json()) as RawLyrics;
      return prepareLyrics(raw);
    })
    .catch(() => prepareLyrics(null));
  cache.set(key, p);
  return p;
}

export function clearLyricsCache(): void {
  cache.clear();
}
