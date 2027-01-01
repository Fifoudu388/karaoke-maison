#!/usr/bin/env python3
"""Auto-alignement mot-à-mot local et gratuit avec faster-whisper.

On transcrit la piste voix isolée (déjà produite par Demucs, ou téléchargée depuis la
branche « audio ») avec des horodatages par mot, puis on aligne le texte connu des
paroles sur ces mots (SequenceMatcher). Aucune clé, aucun fournisseur payant :
faster-whisper est open source (MIT) et tourne sur le CPU des runners GitHub Actions.

Si faster-whisper n'est pas installé ou si la transcription est trop éloignée du texte,
la fonction renvoie None sans faire échouer le traitement des paroles.
"""
from __future__ import annotations

import difflib
import os
import re
import unicodedata

MIN_WORD = 0.08
MAX_WORD = 3.5


def norm_token(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "", s)


def tokenize_line(text: str) -> list[str]:
    return [t for t in re.split(r"\s+", (text or "").strip()) if t]


def lines_from_plain(plain: str) -> list[dict]:
    out = []
    for raw in (plain or "").splitlines():
        t = raw.strip()
        if t:
            out.append({"text": t, "start": 0.0, "end": 0.0, "words": None})
    return out


def _clean_words(words):
    out = []
    for w in words or []:
        if not isinstance(w, dict):
            continue
        text = str(w.get("word") or w.get("text") or "").strip()
        if not text:
            continue
        try:
            start = float(w.get("start"))
            end = float(w.get("end"))
        except (TypeError, ValueError):
            continue
        if end < start:
            start, end = end, start
        out.append({"text": text, "norm": norm_token(text), "start": max(0.0, start), "end": max(0.0, end)})
    out.sort(key=lambda x: (x["start"], x["end"]))
    return out


def align_words_to_lyrics(lines, asr_words, min_match_ratio: float = 0.35):
    """Aligne des lignes de paroles connues sur des mots transcrits (avec horaires).

    Renvoie (nouvelles_lignes, stats) ou (None, stats) si l'alignement est trop incertain.
    """
    lines = [l for l in (lines or []) if isinstance(l, dict) and (l.get("text") or "").strip()]
    asr = [w for w in _clean_words(asr_words) if w["norm"]]
    if not lines or not asr:
        return None, {"reason": "aucune ligne ou aucune transcription", "matched": 0, "lyric_words": 0}

    # Liste à plat des mots des paroles (texte conservé) + index de ligne.
    flat = []
    for li, ln in enumerate(lines):
        for tok in tokenize_line(ln["text"]):
            flat.append({"text": tok, "norm": norm_token(tok), "line": li})
    lyric_norms = [w["norm"] for w in flat]
    asr_norms = [w["norm"] for w in asr]
    if not any(lyric_norms):
        return None, {"reason": "paroles sans mots", "matched": 0, "lyric_words": 0}

    matcher = difflib.SequenceMatcher(None, asr_norms, lyric_norms, autojunk=False)
    times: list[tuple[float, float] | None] = [None] * len(flat)
    matched = 0
    for tag, a0, a1, b0, b1 in matcher.get_opcodes():
        if tag != "equal":
            continue
        for k in range(b1 - b0):
            aw = asr[a0 + k]
            lw = flat[b0 + k]
            if lw["line"] >= 0:
                times[b0 + k] = (aw["start"], aw["end"])
                matched += 1

    ratio = matched / max(1, len(flat))
    stats = {
        "matched": matched,
        "lyric_words": len(flat),
        "match_ratio": round(ratio, 3),
        "asr_words": len(asr),
    }
    if matched < max(3, int(len(flat) * min_match_ratio)):
        stats["reason"] = f"trop peu de mots reconnus ({matched}/{len(flat)})"
        return None, stats

    # Comble les trous (mots non reconnus) entre deux ancres par interpolation
    # proportionnelle à la longueur des mots, sans dépasser les bornes voisines.
    anchors = [i for i, t in enumerate(times) if t is not None]
    def weight(tok: str) -> float:
        return max(1.0, float(len(tok)))

    for pos, idx in enumerate(anchors):
        t = times[idx]
        if t[1] <= t[0]:
            times[idx] = (t[0], t[0] + MIN_WORD)
    for pos in range(len(anchors) - 1):
        a = anchors[pos]
        b = anchors[pos + 1]
        gap = b - a - 1
        if gap <= 0:
            continue
        start_a = times[a][1]
        end_b = times[b][0]
        if end_b <= start_a:
            end_b = start_a + 0.05 * gap
        total = sum(weight(flat[i]["text"]) for i in range(a + 1, b))
        cursor = start_a
        for i in range(a + 1, b):
            share = (end_b - start_a) * (weight(flat[i]["text"]) / total)
            times[i] = (cursor, cursor + share)
            cursor += share
    # Avant le premier ancré et après le dernier ancré : durée courte fictive.
    first = anchors[0]
    if first > 0:
        base = max(0.0, times[first][0] - 0.25 * first)
        step = max(0.05, (times[first][0] - base) / max(1, first))
        for i in range(0, first):
            times[i] = (base + i * step, base + (i + 1) * step)
    last = anchors[-1]
    if last < len(flat) - 1:
        base = times[last][1]
        step = 0.25
        for i in range(last + 1, len(flat)):
            times[i] = (base + (i - last - 1) * step, base + (i - last) * step)

    # Construction des mots par ligne avec horaires propres (bornés, ordonnés).
    out = []
    offset = 0
    prev_end = 0.0
    for li, ln in enumerate(lines):
        toks = tokenize_line(ln["text"])
        words = []
        for j, tok in enumerate(toks):
            st, en = times[offset + j]
            st = max(prev_end, st)
            if en <= st:
                en = st + MIN_WORD
            if en - st > MAX_WORD:
                en = st + MAX_WORD
            words.append({"text": tok, "start": round(st, 3), "end": round(en, 3)})
            prev_end = en
        offset += len(toks)
        if not words:
            continue
        # Les mots d'une même ligne ne se chevauchent pas.
        for j in range(len(words) - 1):
            if words[j]["end"] > words[j + 1]["start"]:
                words[j]["end"] = max(words[j]["start"] + MIN_WORD, words[j + 1]["start"])
        out.append(
            {
                "text": ln["text"].strip(),
                "start": round(words[0]["start"], 3),
                "end": round(words[-1]["end"], 3),
                "words": words,
            }
        )
    if not out:
        stats["reason"] = "aucune ligne alignée"
        return None, stats
    stats["lines"] = len(out)
    return out, stats


def _load_audio_16k(audio_path: str):
    """Décode le MP3 en mono 16 kHz avec ffmpeg (tableau numpy) pour éviter les soucis de version d'av."""
    try:
        import shutil
        import subprocess

        import numpy as np  # type: ignore

        ffmpeg = os.environ.get("FFMPEG_BIN") or shutil.which("ffmpeg")
        if not ffmpeg:
            return audio_path
        p = subprocess.run(
            [ffmpeg, "-v", "error", "-i", audio_path, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
            capture_output=True,
            timeout=120,
        )
        if p.returncode != 0 or not p.stdout:
            return audio_path
        return np.frombuffer(p.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    except Exception:  # noqa: BLE001
        return audio_path


def transcribe_words(audio_path: str, model_size: str | None = None, language: str | None = None, prompt: str | None = None):
    """Transcrit la voix isolée avec faster-whisper et renvoie (mots, langue, erreur).

    `prompt` (début des paroles connues) aide Whisper à reconnaître le vocabulaire et la langue.
    """
    model_size = model_size or os.environ.get("WHISPER_MODEL", "base")
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception as e:  # noqa: BLE001
        return None, None, f"faster-whisper non installé ({e})"
    try:
        cache = os.environ.get("WHISPER_CACHE") or None
        model = WhisperModel(model_size, device="cpu", compute_type="int8", download_root=cache)
        audio_input = _load_audio_16k(audio_path)
        segments, info = model.transcribe(
            audio_input,
            word_timestamps=True,
            vad_filter=True,
            beam_size=1,
            condition_on_previous_text=False,
            language=language or None,
            initial_prompt=prompt or None,
        )
        words = []
        for seg in segments:
            for w in seg.words or []:
                txt = (w.word or "").strip()
                if not txt:
                    continue
                words.append({"text": txt, "start": float(w.start), "end": float(w.end)})
        lang = getattr(info, "language", None)
        return words, lang, None
    except Exception as e:  # noqa: BLE001
        return None, None, f"échec de transcription ({e})"


def align_file(lines, audio_path: str, model_size: str | None = None, language: str | None = None):
    """Transcrit `audio_path` puis aligne `lines` dessus. Renvoie (lignes, stats, erreur)."""
    prompt = " ".join((l.get("text") or "").strip() for l in (lines or [])[:12]).strip()[:400] or None
    words, lang, err = transcribe_words(audio_path, model_size=model_size, language=language, prompt=prompt)
    if err:
        return None, {"reason": err}, err
    if not words:
        return None, {"reason": "transcription vide"}, "transcription vide (voix isolée inaudible ?)"
    new_lines, stats = align_words_to_lyrics(lines, words)
    stats["language"] = lang
    stats["model"] = model_size or os.environ.get("WHISPER_MODEL", "base")
    if new_lines is None:
        return None, stats, stats.get("reason") or "alignement incertain"
    return new_lines, stats, None
