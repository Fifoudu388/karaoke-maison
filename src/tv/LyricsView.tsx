import { useMemo } from 'react';
import { activeLineIndex } from '../lib/lyrics';
import type { PreparedLyrics, TimedLine } from '../lib/types';

/** Durée minimale d'un blanc (secondes) pour montrer l'interlude ♪ ; en dessous, la ligne reste affichée. */
const DEFAULT_INTERLUDE_SEC = 2.5;
/** Délai après la fin de la dernière ligne avant l'écran « Fin de la chanson ». */
const END_DELAY = 0.35;

function WordLine({ line, time }: { line: TimedLine; time: number }) {
  return (
    <div className="lyric-words">
      {line.words.map((w, i) => {
        const state = time >= w.end ? 'sung' : time >= w.start ? 'active' : 'todo';
        return (
          <span key={i} className={`word word-${state}`}>
            {w.text}
          </span>
        );
      })}
    </div>
  );
}

function Interlude() {
  return (
    <div className="interlude" aria-label="Interlude musical">
      <span>♪</span>
      <span>♫</span>
      <span>♪</span>
    </div>
  );
}

export function LyricsView({
  lyrics,
  time,
  title,
  interludeSec = DEFAULT_INTERLUDE_SEC,
}: {
  lyrics: PreparedLyrics;
  time: number;
  title: string;
  interludeSec?: number;
}) {
  const page = useMemo(() => {
    if (lyrics.mode !== 'plain') return null;
    const perPage = 8;
    const pages: string[][] = [];
    for (let i = 0; i < lyrics.plainLines.length; i += perPage) pages.push(lyrics.plainLines.slice(i, i + perPage));
    return pages.length ? pages : [['']];
  }, [lyrics]);

  const gapSec = Number.isFinite(interludeSec) ? Math.min(8, Math.max(1, interludeSec)) : DEFAULT_INTERLUDE_SEC;

  if (lyrics.mode === 'none') {
    return (
      <div className="lyrics lyrics-none">
        <div className="inst-disc">
          <span>♪</span>
        </div>
        <div className="inst-title">{title}</div>
        <div className="inst-sub">Instrumental — à vous de chanter !</div>
      </div>
    );
  }

  if (lyrics.mode === 'plain' && page) {
    const idx = Math.floor(time / 16) % page.length;
    return (
      <div className="lyrics lyrics-plain">
        <div className="plain-badge">Paroles non synchronisées</div>
        <div className="plain-page" key={idx}>
          {page[idx].map((l, i) => (
            <div key={i} className="plain-line">
              {l}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const { lines } = lyrics;
  const idx = activeLineIndex(lines, time);
  const first = lines[0];

  if (idx < 0) {
    // Avant la première ligne : l'interlude ♪ n'apparaît que si l'intro dure au moins le seuil.
    if (!first || first.start >= gapSec) {
      return (
        <div className="lyrics">
          <div className="lyric-prev">&nbsp;</div>
          <div className="lyric-current lyric-interlude" key="intro">
            <Interlude />
          </div>
          <div className="lyric-next">
            <span className="lyric-next-label">Bientôt</span>
            <span className="lyric-next-text">{first ? first.text : ''}</span>
          </div>
        </div>
      );
    }
    // Intro très courte : on montre déjà la première ligne (mots pas encore allumés).
    return (
      <div className="lyrics">
        <div className="lyric-prev">&nbsp;</div>
        <div className="lyric-current" key="pre-first">
          <WordLine line={first} time={time} />
        </div>
        <div className="lyric-next">
          {lines[1] ? (
            <>
              <span className="lyric-next-label">Ensuite</span>
              <span className="lyric-next-text">{lines[1].text}</span>
            </>
          ) : (
            <span className="lyric-next-text lyric-end">Dernière ligne</span>
          )}
        </div>
      </div>
    );
  }

  const line = lines[idx];
  const next = lines[idx + 1] ?? null;
  const prev = idx > 0 ? lines[idx - 1] : null;
  const isInterludeText = line.text === '♪' || !line.words.length;

  // Après la dernière ligne : plus de ♪ jusqu'à la fin du morceau, écran de fin propre.
  if (!next && time > line.end + END_DELAY) {
    return (
      <div className="lyrics">
        <div className="lyric-prev">{line.text !== '♪' ? line.text : '\u00a0'}</div>
        <div className="lyric-current lyric-end-song" key="end">
          Fin de la chanson
        </div>
        <div className="lyric-next">
          <span className="lyric-next-text lyric-end">Merci d'avoir chanté !</span>
        </div>
      </div>
    );
  }

  // Blanc entre deux lignes : ♪ seulement s'il dure au moins le seuil (les micro-blancs gardent la ligne).
  const silentFor = time - line.end;
  if (next && silentFor >= gapSec) {
    return (
      <div className="lyrics">
        <div className="lyric-prev">{prev && prev.text !== '♪' ? prev.text : '\u00a0'}</div>
        <div className="lyric-current lyric-interlude" key={`gap-${idx}`}>
          <Interlude />
        </div>
        <div className="lyric-next lyric-next-strong">
          <span className="lyric-next-label">Ensuite</span>
          <span className="lyric-next-text">{next.text === '♪' ? '♪' : next.text}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="lyrics">
      <div className="lyric-prev">{prev && prev.text !== '♪' ? prev.text : '\u00a0'}</div>
      <div className="lyric-current" key={`line-${idx}`}>
        {isInterludeText ? <Interlude /> : <WordLine line={line} time={time} />}
      </div>
      <div className="lyric-next">
        {next ? (
          <>
            <span className="lyric-next-label">Ensuite</span>
            <span className="lyric-next-text">{next.text}</span>
          </>
        ) : (
          <span className="lyric-next-text lyric-end">Dernière ligne</span>
        )}
      </div>
    </div>
  );
}
