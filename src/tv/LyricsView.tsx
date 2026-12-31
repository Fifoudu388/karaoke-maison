import { useMemo } from 'react';
import { activeLineIndex } from '../lib/lyrics';
import type { PreparedLyrics, TimedLine } from '../lib/types';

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

export function LyricsView({ lyrics, time, title }: { lyrics: PreparedLyrics; time: number; title: string }) {
  const page = useMemo(() => {
    if (lyrics.mode !== 'plain') return null;
    const perPage = 8;
    const pages: string[][] = [];
    for (let i = 0; i < lyrics.plainLines.length; i += perPage) pages.push(lyrics.plainLines.slice(i, i + perPage));
    return pages.length ? pages : [['']];
  }, [lyrics]);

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

  const line = lines[idx];
  const next = lines[idx + 1] ?? null;
  const prev = idx > 0 ? lines[idx - 1] : null;
  const isInterludeText = line.text === '♪' || !line.words.length;
  const inGap = time > line.end + 0.35;
  if (inGap) {
    return (
      <div className="lyrics">
        <div className="lyric-prev">{prev && prev.text !== '♪' ? prev.text : '\u00a0'}</div>
        <div className="lyric-current lyric-interlude" key={`gap-${idx}`}>
          <Interlude />
        </div>
        <div className="lyric-next lyric-next-strong">
          {next ? (
            <>
              <span className="lyric-next-label">Ensuite</span>
              <span className="lyric-next-text">{next.text === '♪' ? '♪' : next.text}</span>
            </>
          ) : (
            <span className="lyric-next-text lyric-end">Fin de la chanson</span>
          )}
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
