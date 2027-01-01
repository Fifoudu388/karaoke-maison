#!/usr/bin/env python3
"""Réaligne complètement les paroles d'un titre (ou de toute la bibliothèque).

Pour un titre tapé par son nom (ou son identifiant) :
  1. retrouve la chanson dans library/index.json (insensible à la casse et aux accents,
     tolère un titre partiel ou une petite faute de frappe) ;
  2. reprend le texte des paroles déjà publiées (library/lyrics/<id>.json), ou à défaut
     les fournisseurs gratuits (lrc.red d'abord, LRCLIB en repli, Lyrics.ovh) ;
  3. télécharge la piste voix déjà publiée (audio/<id>.vocals.mp3), ou à défaut
     l'instrumental, sans jamais réencoder l'audio ;
  4. ré-aligne tous les mots de zéro avec faster-whisper sur cette piste ;
  5. réécrit library/lyrics/<id>.json et met à jour library/index.json seulement si
     l'alignement a réussi (sinon la bibliothèque n'est pas touchée) ;
  6. écrit un résumé clair dans le résumé du run GitHub Actions (scores avant/après,
     piste utilisée, et la raison exacte en cas d'échec).

Exemples :
  python3 scripts/realign_lyrics.py --titre "Balance ton quoi"
  python3 scripts/realign_lyrics.py --titre "Suzane"
  python3 scripts/realign_lyrics.py --titre "toto-africa"
  python3 scripts/realign_lyrics.py --all
  python3 scripts/realign_lyrics.py --titre "Africa" --dry-run
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import sys
import tempfile
import unicodedata
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import auto_align  # noqa: E402
import build_song as bs  # noqa: E402
import repair_lyrics as rl  # noqa: E402
from lyrics_quality import evaluate_lyrics, stamp, summary_table  # noqa: E402

REPO = os.environ.get("GITHUB_REPOSITORY", "Fifoudu388/karaoke-maison")
AUDIO_BRANCH_BASE = os.environ.get("AUDIO_BRANCH_BASE", f"https://raw.githubusercontent.com/{REPO}/audio")
RELEASE_BASE = os.environ.get("RELEASE_BASE", f"https://github.com/{REPO}/releases/download/library")
ALIGNED_BY = "faster-whisper"
MIN_AUDIO_BYTES = 10_000


def log(*a):
    print(*a, flush=True)


def norm(s: str) -> str:
    """Minuscules, sans accents ni ponctuation, espaces simples."""
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def song_label(song: dict) -> str:
    title = (song.get("title") or song.get("id") or "").strip()
    artist = (song.get("artist") or "").strip()
    return f"{title} — {artist}" if artist else title


def _score_song(song: dict, q: str) -> float:
    variants = [
        norm(song.get("title") or ""),
        norm(f"{song.get('title') or ''} {song.get('artist') or ''}"),
        norm(f"{song.get('artist') or ''} {song.get('title') or ''}"),
        norm(song.get("id") or ""),
    ]
    q_tokens = q.split()
    best = 0.0
    for v in variants:
        if not v:
            continue
        if v == q:
            best = max(best, 1.0)
        elif v.startswith(q) or v.endswith(q):
            best = max(best, 0.92)
        elif q in v:
            best = max(best, 0.9)
        elif len(v) >= 4 and v in q:
            best = max(best, 0.85)
        else:
            toks = set(v.split())
            if q_tokens and all(t in toks for t in q_tokens):
                best = max(best, 0.82)
            ratio = difflib.SequenceMatcher(None, q, v).ratio()
            best = max(best, ratio * 0.8)
    return best


def resolve_song(songs: list[dict], query: str) -> tuple[dict | None, str]:
    """Retrouve une chanson par titre, artiste ou identifiant.

    Renvoie (chanson, "") si trouvée, sinon (None, message clair listant les titres proches).
    """
    q = norm(query)
    if not q:
        return None, "Le champ « titre » est vide : tape le nom d'une chanson (ex. Balance ton quoi) ou coche « tout reconstruire »."
    scored = sorted(((_score_song(s, q), s) for s in songs), key=lambda x: -x[0])
    exact = [s for sc, s in scored if sc >= 1.0]
    if len(exact) == 1:
        return exact[0], ""
    if len(exact) > 1:
        listing = ", ".join(f"« {song_label(s)} » (`{s.get('id')}`)" for s in exact[:8])
        return None, f"Plusieurs titres correspondent exactement à « {query.strip()} » : {listing}. Précise avec l'identifiant (entre parenthèses)."

    top_score, top_song = scored[0] if scored else (0.0, None)
    second_score = scored[1][0] if len(scored) > 1 else 0.0
    # Plusieurs titres presque aussi proches : on demande de préciser plutôt que de deviner.
    near_top = [(sc, s) for sc, s in scored if sc >= max(0.72, top_score - 0.05)]
    if len(near_top) > 1:
        listing = ", ".join(f"« {song_label(s)} » (`{s.get('id')}`)" for _, s in near_top[:6])
        return None, f"Plusieurs titres correspondent à « {query.strip()} » : {listing}. Précise le titre ou l'identifiant."
    if top_song is not None and top_score >= 0.72 and (top_score - second_score >= 0.06 or top_score >= 0.85):
        return top_song, ""

    # Proches / plusieurs correspondances : on montre les candidats les plus plausibles.
    plausible = [(sc, s) for sc, s in scored if sc >= 0.45][:6]
    if len(plausible) > 1 and plausible[0][0] - plausible[1][0] < 0.06:
        listing = ", ".join(f"« {song_label(s)} » (`{s.get('id')}`)" for _, s in plausible)
        return None, f"Plusieurs titres ressemblent à « {query.strip()} » : {listing}. Précise le titre ou l'identifiant."
    close = scored[:8]
    listing = ", ".join(f"« {song_label(s)} »" for sc, s in close if sc > 0.15) or ", ".join(
        f"« {song_label(s)} »" for _, s in scored[:10]
    )
    return None, f"Aucun titre ne correspond à « {query.strip()} ». Titres proches : {listing}."


def track_candidates(song_id: str, dest_dir: Path) -> list[tuple[str, str, Path]]:
    """Pistes déjà publiées à essayer, dans l'ordre : voix isolée, puis instrumental."""
    return [
        ("piste voix", f"{AUDIO_BRANCH_BASE}/{song_id}.vocals.mp3", dest_dir / f"{song_id}.vocals.mp3"),
        ("piste audio (instrumental)", f"{AUDIO_BRANCH_BASE}/{song_id}.mp3", dest_dir / f"{song_id}.mp3"),
        ("piste audio (release)", f"{RELEASE_BASE}/{song_id}.mp3", dest_dir / f"{song_id}.release.mp3"),
    ]


def download_url(url: str, dest: Path) -> tuple[bool, str]:
    """Télécharge une piste déjà publiée (aucun réencodage)."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": bs.UA})
        with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
        size = dest.stat().st_size
        if size < MIN_AUDIO_BYTES:
            dest.unlink(missing_ok=True)
            return False, f"fichier trop petit ({size} octets)"
        return True, ""
    except Exception as e:  # noqa: BLE001
        return False, f"inaccessible ({e})"


def source_lines_for(root: Path, song: dict) -> tuple[list[dict], dict | None, str]:
    """Texte des paroles à réaligner : existant en priorité, sinon fournisseurs gratuits."""
    data, _q = rl.load_current(root, song)
    lines: list[dict] = []
    if data:
        for ln in data.get("lines") or []:
            if isinstance(ln, dict) and (ln.get("text") or "").strip():
                lines.append({"text": str(ln["text"]).strip(), "start": 0.0, "end": 0.0, "words": None})
        if not lines and (data.get("plain") or "").strip():
            lines = auto_align.lines_from_plain(data["plain"])
        if lines:
            return lines, data, ""
    # Pas (ou plus) de paroles publiées : on reprend un texte propre chez les fournisseurs gratuits.
    chosen, err = rl.choose_for_song(song)
    if chosen is None:
        return [], data, err or "aucune parole disponible dans library/lyrics ni chez les fournisseurs"
    if chosen.get("lines"):
        for ln in chosen["lines"]:
            if isinstance(ln, dict) and (ln.get("text") or "").strip():
                lines.append({"text": str(ln["text"]).strip(), "start": 0.0, "end": 0.0, "words": None})
    elif (chosen.get("plain") or "").strip():
        lines = auto_align.lines_from_plain(chosen["plain"])
    if not lines:
        return [], data, "paroles trouvées mais sans texte exploitable"
    return lines, None, ""


def write_json_atomic(path: Path, obj: dict, indent: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    if indent is None:
        text = json.dumps(obj, ensure_ascii=False)
    else:
        text = json.dumps(obj, ensure_ascii=False, indent=indent) + "\n"
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def realign_one(root: Path, song: dict, model: str, language: str, dry_run: bool) -> tuple[dict, bool]:
    """Réaligne une chanson. N'écrit rien si l'alignement échoue."""
    sid = str(song.get("id") or "")
    title = song.get("title") or sid
    artist = song.get("artist") or ""
    duration = song.get("duration")
    log(f"\n=== {title} — {artist} ({sid}) ===")

    cur_data, _cur_q = rl.load_current(root, song)
    cur_word = bool((cur_data or {}).get("hasWordSync", song.get("hasWordSync")))
    before_q = evaluate_lyrics((cur_data or {}).get("lines") or [], cur_word, duration)
    row = {
        "id": sid,
        "title": title,
        "artist": artist,
        "before": before_q,
        "after": None,
        "hasWordSync": cur_word,
        "source": (cur_data or {}).get("source") or song.get("lyricsSource"),
        "status": "",
    }

    lines, base_data, text_err = source_lines_for(root, song)
    if not lines:
        row["status"] = f"échec : {text_err}"
        log("  ", row["status"])
        return row, False

    aligned = None
    astats: dict = {}
    audio_label = ""
    attempts: list[str] = []
    with tempfile.TemporaryDirectory() as td:
        for label, url, dest in track_candidates(sid, Path(td)):
            ok, derr = download_url(url, dest)
            if not ok:
                attempts.append(f"{label} : {derr}")
                continue
            log(f"  Essai sur {label} — alignement local avec faster-whisper (modèle {model})…")
            aligned, astats, aerr = auto_align.align_file(
                lines, str(dest), model_size=model, language=language or None
            )
            if aligned:
                audio_label = label
                break
            reason = aerr or astats.get("reason") or "alignement incertain"
            matched = astats.get("matched")
            total = astats.get("lyric_words")
            detail = f" ({matched}/{total} mots reconnus)" if matched is not None and total else ""
            attempts.append(f"{label} : {reason}{detail}")
            aligned = None

    if not aligned:
        row["status"] = "échec : " + (" ; ".join(attempts) or "aucune piste voix ou audio publiée")
        row["after"] = before_q
        log("  ", row["status"])
        return row, False

    new_q = evaluate_lyrics(aligned, True, duration)
    payload: dict = dict(base_data) if isinstance(base_data, dict) else {}
    if not payload:
        payload = {
            "source": song.get("lyricsSource"),
            "matchedTrack": None,
            "matchedArtist": None,
        }
    payload["hasLyrics"] = True
    payload["hasWordSync"] = True
    payload["lines"] = aligned
    payload["plain"] = ""
    payload["alignedBy"] = ALIGNED_BY
    payload["quality"] = new_q
    for k in ("matchedTrack", "matchedArtist"):
        if payload.get(k) is None:
            payload.pop(k, None)

    row["after"] = new_q
    row["hasWordSync"] = True
    row["alignedBy"] = ALIGNED_BY
    row["source"] = payload.get("source") or song.get("lyricsSource")
    row["status"] = f"réalignée ({audio_label}, {astats.get('matched')}/{astats.get('lyric_words')} mots reconnus)"
    log(
        f"  Réalignée : score {before_q.get('score')} ({before_q.get('grade')}) → {new_q.get('score')} ({new_q.get('grade')})"
        f" · {astats.get('matched')}/{astats.get('lyric_words')} mots reconnus · {audio_label}"
    )

    if not dry_run:
        lyrics_path = root / "library" / "lyrics" / f"{sid}.json"
        index_path = root / "library" / "index.json"
        try:
            write_json_atomic(lyrics_path, payload)
            song["hasLyrics"] = True
            song["hasWordSync"] = True
            if payload.get("source"):
                song["lyricsSource"] = payload["source"]
            song["lyricsQuality"] = new_q.get("score")
            song["lyricsGrade"] = new_q.get("grade")
            song["lyricsAlignedBy"] = ALIGNED_BY
            idx = json.loads(index_path.read_text(encoding="utf-8"))
            for entry in idx.get("songs") or []:
                if entry.get("id") == sid:
                    entry.update(
                        {
                            "hasLyrics": True,
                            "hasWordSync": True,
                            "lyricsSource": payload.get("source") or entry.get("lyricsSource"),
                            "lyricsQuality": new_q.get("score"),
                            "lyricsGrade": new_q.get("grade"),
                            "lyricsAlignedBy": ALIGNED_BY,
                        }
                    )
            idx["updatedAt"] = stamp()
            write_json_atomic(index_path, idx, indent=2)
        except Exception as e:  # noqa: BLE001
            row["status"] = f"échec : écriture impossible ({e}) — bibliothèque non modifiée"
            row["after"] = before_q
            row["hasWordSync"] = cur_word
            log("  ", row["status"])
            return row, False
    return row, True


def write_summary(text: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    try:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")
    except OSError:
        pass


def report_text(header: str, rows: list[dict], intro: str, note: str = "") -> str:
    ok = [r for r in rows if (r.get("status") or "").startswith("réalignée")]
    failures = [r for r in rows if r not in ok]
    text = f"### {header}\n\n{intro}\n\n"
    if rows:
        text += summary_table(rows)
    if failures:
        text += "\n**Échecs / points à vérifier :**\n"
        for r in failures:
            text += f"- « {r.get('title') or r.get('id')} » (`{r.get('id')}`) : {r.get('status') or 'échec'}\n"
    if note:
        text += "\n" + note + "\n"
    text += f"\n_Réussies : {len(ok)} · échecs : {len(failures)}._\n"
    return text


def main() -> int:
    ap = argparse.ArgumentParser(description="Réaligne complètement les paroles d'un titre (ou de toute la bibliothèque).")
    ap.add_argument("--root", default=".", help="Racine du dépôt (défaut : dossier courant)")
    ap.add_argument("--titre", default=os.environ.get("TITRE", ""), help="Titre, artiste ou identifiant à retrouver")
    ap.add_argument("--all", action="store_true", help="Réaligner toutes les chansons de la bibliothèque")
    ap.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "base"), help="Modèle faster-whisper (défaut : base)")
    ap.add_argument("--language", default=os.environ.get("WHISPER_LANGUAGE", ""), help="Langue forcée (facultatif)")
    ap.add_argument("--dry-run", action="store_true", help="Afficher le résultat sans écrire aucun fichier")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    index_path = root / "library" / "index.json"
    if not index_path.exists():
        text = report_text(f"Réalignement des paroles ({stamp()})", [], "", "**Erreur :** `library/index.json` est introuvable.")
        log(text)
        write_summary(text)
        return 1
    idx = json.loads(index_path.read_text(encoding="utf-8"))
    songs: list[dict] = idx.get("songs") or []
    if not songs:
        text = report_text(f"Réalignement des paroles ({stamp()})", [], "", "**Erreur :** la bibliothèque est vide.")
        log(text)
        write_summary(text)
        return 1

    query = (args.titre or "").strip()
    all_flag = bool(args.all) or os.environ.get("TOUT", "").strip().lower() in ("1", "true", "yes", "oui", "on")

    if all_flag:
        selected = list(songs)
        intro = f"**Demande :** toutes les chansons ({len(selected)}) — alignement local faster-whisper (modèle {args.model})."
    elif query:
        song, err = resolve_song(songs, query)
        if song is None:
            text = report_text(f"Réalignement des paroles ({stamp()})", [], f"**Demande :** « {query} »\n\n**Erreur :** {err}", "La bibliothèque n'a pas été modifiée.")
            log("\n" + text)
            write_summary(text)
            return 1
        selected = [song]
        intro = (
            f"**Demande :** « {query} » → **{song_label(song)}** (`{song.get('id')}`)\n\n"
            f"Alignement local faster-whisper (modèle {args.model}) sur la piste déjà publiée."
        )
    else:
        text = report_text(
            f"Réalignement des paroles ({stamp()})",
            [],
            "**Erreur :** indique un titre dans le champ « titre » (ex. Balance ton quoi, Africa, Suzane…), ou coche « tout reconstruire ».",
            "La bibliothèque n'a pas été modifiée.",
        )
        log("\n" + text)
        write_summary(text)
        return 1

    rows: list[dict] = []
    for n, song in enumerate(selected, 1):
        if len(selected) > 1:
            log(f"\n[{n}/{len(selected)}]")
        try:
            row, _ok = realign_one(root, song, args.model, args.language, args.dry_run)
        except Exception as e:  # noqa: BLE001
            row = {
                "id": song.get("id"),
                "title": song.get("title") or song.get("id"),
                "artist": song.get("artist") or "",
                "before": None,
                "after": None,
                "hasWordSync": False,
                "source": song.get("lyricsSource"),
                "status": f"échec : erreur inattendue ({e})",
            }
            log("  ", row["status"])
        rows.append(row)

    succeeded = [r for r in rows if (r.get("status") or "").startswith("réalignée")]
    note = ""
    if args.dry_run:
        note = "_Mode essai : aucun fichier n'a été modifié._"
    elif succeeded:
        note = "Les paroles réalignées et `library/index.json` sont prêts à être publiés sur `main`."
    text = report_text(f"Réalignement des paroles ({stamp()})", rows, intro, note)

    # Résumé lisible aussi dans le journal du run.
    log("\n" + text)
    write_summary(text)

    if all_flag:
        return 0 if succeeded else 1
    return 0 if succeeded else 1


if __name__ == "__main__":
    sys.exit(main())
