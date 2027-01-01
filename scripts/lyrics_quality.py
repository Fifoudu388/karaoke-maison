#!/usr/bin/env python3
"""Score de qualité des paroles d'une chanson (mot-à-mot, couverture, régularité).

Le score va de 0 à 100 et sert à :
  - classer les candidats d'un même fournisseur (on garde le meilleur) ;
  - signaler les chansons faibles dans le résumé des workflows ;
  - décider si un alignement local (faster-whisper) vaut la peine d'être lancé.
"""
from __future__ import annotations

from datetime import datetime, timezone

# Seuils (même logique que l'affichage TV par défaut : 2,5 s).
SHORT_GAP = 0.35
LONG_GAP = 2.5
MIN_WORD = 0.12
MAX_WORD = 2.5
MAX_WORD_LINE_SPAN = 15.0


def _grade(score: float) -> str:
    if score >= 85:
        return "excellent"
    if score >= 70:
        return "bon"
    if score >= 50:
        return "moyen"
    return "faible"


def evaluate_lyrics(lines, has_word_sync: bool, duration: float | None = None) -> dict:
    """Calcule un score 0–100 et des statistiques simples sur des lignes normalisées."""
    lines = [l for l in (lines or []) if isinstance(l, dict)]
    n = len(lines)
    stats = {
        "score": 0,
        "grade": "faible",
        "lines": n,
        "word_lines": 0,
        "word_coverage": 0.0,
        "word_sync": bool(has_word_sync),
        "odd_words": 0,
        "words": 0,
        "short_gaps": 0,
        "long_gaps": 0,
        "max_line_span": 0.0,
        "first_start": None,
        "last_end": None,
        "coverage": 0.0,
        "issues": [],
    }
    if not n:
        stats["issues"].append("aucune ligne")
        return stats

    word_lines = 0
    odd_words = 0
    words_total = 0
    short_gaps = 0
    long_gaps = 0
    max_span = 0.0
    unsorted = 0
    bad_span = 0
    prev_start = -1.0
    for i, ln in enumerate(lines):
        start = float(ln.get("start") or 0.0)
        end = float(ln.get("end") or 0.0)
        if start < prev_start - 1e-6:
            unsorted += 1
        prev_start = start
        span = end - start
        max_span = max(max_span, span)
        if span <= 0:
            bad_span += 1
        ws = ln.get("words") or []
        if ws:
            word_lines += 1
            for w in ws:
                words_total += 1
                wd = float(w.get("end") or 0.0) - float(w.get("start") or 0.0)
                if wd < MIN_WORD or wd > MAX_WORD:
                    odd_words += 1
        if i + 1 < n:
            nxt = float(lines[i + 1].get("start") or 0.0)
            gap = nxt - end
            if gap >= LONG_GAP:
                long_gaps += 1
            elif gap >= SHORT_GAP:
                short_gaps += 1

    first_start = float(lines[0].get("start") or 0.0)
    last_end = max(float(ln.get("end") or 0.0) for ln in lines)
    word_cov = word_lines / n if n else 0.0
    coverage = 1.0
    if duration and duration > 0:
        coverage = max(0.0, min(1.0, last_end / float(duration)))

    score = 40.0  # lignes présentes et exploitables
    if has_word_sync and word_lines:
        score += 45.0 * word_cov
    if duration and duration > 0:
        score += 15.0 * coverage
    else:
        score += 8.0
    if words_total:
        odd_ratio = odd_words / words_total
        score -= min(20.0, odd_ratio * 60.0)
    if has_word_sync and max_span > MAX_WORD_LINE_SPAN:
        score -= min(10.0, (max_span - MAX_WORD_LINE_SPAN) * 0.8)
    if unsorted:
        score -= min(15.0, unsorted * 3.0)
    if bad_span:
        score -= min(10.0, bad_span * 2.0)
    score = max(0.0, min(100.0, round(score, 1)))

    if not has_word_sync or not word_lines:
        stats["issues"].append("pas de mot-à-mot (mots estimés)")
    if odd_words:
        stats["issues"].append(f"{odd_words} mot(s) de durée aberrante")
    if unsorted:
        stats["issues"].append("horaires désordonnés")
    if bad_span:
        stats["issues"].append("ligne(s) de durée nulle")
    if duration and coverage < 0.6:
        stats["issues"].append(f"paroles courtes ({int(coverage * 100)} % de la durée)")

    stats.update(
        {
            "score": score,
            "grade": _grade(score),
            "word_lines": word_lines,
            "word_coverage": round(word_cov, 3),
            "odd_words": odd_words,
            "words": words_total,
            "short_gaps": short_gaps,
            "long_gaps": long_gaps,
            "max_line_span": round(max_span, 2),
            "first_start": round(first_start, 3),
            "last_end": round(last_end, 3),
            "coverage": round(coverage, 3),
        }
    )
    return stats


def is_weak(has_word_sync: bool, quality: dict | None) -> bool:
    """Vrai si la chanson mérite une réparation des paroles (pas de mot-à-mot ou score bas)."""
    if not has_word_sync:
        return True
    score = float((quality or {}).get("score") or 0)
    return score < 70.0


def summary_table(rows: list[dict]) -> str:
    """Tableau Markdown pour le résumé du run GitHub Actions."""
    if not rows:
        return "_Aucune chanson traitée._\n"
    lines = [
        "| Chanson | Avant | Après | Mot-à-mot | Source | Résultat |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        before = r.get("before")
        after = r.get("after")
        before_txt = f"{before.get('score')} ({before.get('grade')})" if before else "—"
        after_txt = f"{after.get('score')} ({after.get('grade')})" if after else "—"
        ws = "oui" if r.get("hasWordSync") else "non"
        if r.get("alignedBy"):
            ws += f" ({r.get('alignedBy')})"
        label = f"{r.get('title') or r.get('id')} — {r.get('artist') or ''}".strip(" —")
        lines.append(
            f"| {label} (`{r.get('id')}`) | {before_txt} | {after_txt} | {ws} | {r.get('source') or '—'} | {r.get('status') or ''} |"
        )
    return "\n".join(lines) + "\n"


def stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
