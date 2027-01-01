#!/usr/bin/env python3
"""Répare les paroles d'une ou plusieurs chansons SANS réencoder l'audio ni utiliser de cookies.

Pour chaque chanson :
  1. interroge les fournisseurs gratuits (lrc.red en premier, LRCLIB en repli, Lyrics.ovh en dernier recours) ;
  2. choisit les meilleures paroles (mot-à-mot qui colle à la durée, sinon ligne par ligne,
     sinon texte simple) avec le score de qualité de lyrics_quality.py ;
  3. si le mot-à-mot manque ou si le score est faible, aligne localement les mots sur la piste
     voix isolée (déjà publiée dans la branche « audio ») avec faster-whisper (gratuit, open source) ;
  4. remplace library/lyrics/<id>.json et les champs de library/index.json seulement si le
     résultat est meilleur que l'existant ;
  5. écrit un rapport de qualité dans le résumé du run.

Exemples :
  python3 scripts/repair_lyrics.py --ids toto-africa,renaud-mistral-gagnant
  python3 scripts/repair_lyrics.py                 # chansons faibles uniquement
  python3 scripts/repair_lyrics.py --all
  python3 scripts/repair_lyrics.py --dry-run --no-auto-align
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import auto_align  # noqa: E402
import build_song as bs  # noqa: E402
from lyrics_quality import evaluate_lyrics, is_weak, stamp, summary_table  # noqa: E402

REPO = os.environ.get("GITHUB_REPOSITORY", "Fifoudu388/karaoke-maison")
AUDIO_BRANCH_BASE = os.environ.get("AUDIO_BRANCH_BASE", f"https://raw.githubusercontent.com/{REPO}/audio")
WEAK_SCORE = 70.0


def log(*a):
    print(*a, flush=True)


def download_vocals(song_id: str, dest: Path) -> tuple[bool, str]:
    url = f"{AUDIO_BRANCH_BASE}/{song_id}.vocals.mp3"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": bs.UA})
        with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
        if dest.stat().st_size < 10_000:
            return False, "piste voix vide"
        return True, ""
    except Exception as e:  # noqa: BLE001
        return False, f"piste voix inaccessible ({e})"


def load_current(root: Path, song: dict) -> tuple[dict | None, dict | None]:
    path = root / "library" / "lyrics" / f"{song['id']}.json"
    if not path.exists():
        return None, None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None, None
    q = data.get("quality")
    if not isinstance(q, dict) or "score" not in q:
        q = evaluate_lyrics(data.get("lines") or [], bool(data.get("hasWordSync")), song.get("duration"))
    return data, q


def choose_for_song(song: dict, source: str = "all") -> tuple[dict | None, str]:
    """Interroge les fournisseurs et renvoie le meilleur résultat (sans auto-alignement).

    ``source`` = "all" (ordre par défaut : lrc.red puis LRCLIB puis Lyrics.ovh),
    "lrc.red" (uniquement lrc.red) ou "lrclib" (uniquement LRCLIB).
    """
    title, artist, duration = song.get("title") or "", song.get("artist") or "", song.get("duration")
    cands = []
    specific = (source or "all").strip().lower()
    if specific == "lrc.red":
        try:
            cands.extend(bs.fetch_lrcred_candidates(title, artist, duration))
        except Exception as e:  # noqa: BLE001
            log("  lrc.red échec :", e)
        if not cands:
            return None, "lrc.red n'a pas de paroles utilisables"
    elif specific == "lrclib":
        try:
            cands.extend(bs.fetch_lyrics_candidates(title, artist, duration))
        except Exception as e:  # noqa: BLE001
            log("  LRCLIB échec :", e)
        if not cands:
            return None, "LRCLIB n'a pas de paroles utilisables"
    else:
        # Source par défaut : lrc.red d'abord ; LRCLIB en repli s'il n'y a pas de mot-à-mot lrc.red
        # qui colle à la durée (LRCLIB mot-à-mot reste prioritaire sur lrc.red ligne par ligne).
        try:
            cands.extend(bs.fetch_lrcred_candidates(title, artist, duration))
        except Exception as e:  # noqa: BLE001
            log("  lrc.red échec :", e)
        if not bs.has_word_match(cands, duration):
            try:
                cands.extend(bs.fetch_lyrics_candidates(title, artist, duration))
            except Exception as e:  # noqa: BLE001
                log("  LRCLIB échec :", e)
        if not any((c.get("syncedLyrics") or c.get("lyricsfile")) for c in cands):
            try:
                cands.extend(bs.fetch_lyricsovh(title, artist, duration))
            except Exception as e:  # noqa: BLE001
                log("  lyrics.ovh échec :", e)
    if not cands:
        return None, "aucun fournisseur n'a de paroles"
    chosen = bs.choose_lyrics(cands, duration)
    if not chosen.get("lines") and not (chosen.get("plain") or "").strip():
        return None, "aucun fournisseur n'a de paroles exploitables"
    return chosen, ""


def main():
    ap = argparse.ArgumentParser(description="Répare les paroles sans réencoder l'audio.")
    ap.add_argument("--root", default=".", help="Racine du dépôt (défaut : dossier courant)")
    ap.add_argument("--ids", default=os.environ.get("IDS", ""), help="Ids séparés par des virgules")
    ap.add_argument("--all", action="store_true", help="Toutes les chansons de la bibliothèque")
    ap.add_argument("--weak", action="store_true", help="Chansons faibles uniquement (défaut)")
    ap.add_argument("--no-auto-align", action="store_true", help="Ne pas lancer faster-whisper")
    ap.add_argument("--auto-align", dest="auto_align", action="store_true", default=None, help="Forcer l'alignement local")
    ap.add_argument("--force", action="store_true", help="Remplacer même si le score baisse")
    ap.add_argument(
        "--source",
        default=os.environ.get("SOURCE", "all"),
        choices=["all", "lrc.red", "lrclib"],
        help="Fournisseur forcé : all (ordre par défaut), lrc.red ou lrclib",
    )
    ap.add_argument(
        "--max-drop",
        type=float,
        default=(float(os.environ["MAX_DROP"]) if os.environ.get("MAX_DROP", "").strip() else None),
        help="Perte maximale de score autorisée lors d'un remplacement forcé (points)",
    )
    ap.add_argument("--dry-run", action="store_true", help="Afficher le rapport sans écrire les fichiers")
    ap.add_argument("--limit", type=int, default=0, help="Limiter le nombre de chansons traitées")
    ap.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "base"), help="Modèle faster-whisper (défaut : base)")
    ap.add_argument("--language", default=os.environ.get("WHISPER_LANGUAGE", ""), help="Langue forcée (facultatif)")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    index_path = root / "library" / "index.json"
    lyrics_dir = root / "library" / "lyrics"
    idx = json.loads(index_path.read_text(encoding="utf-8"))
    songs = idx.get("songs") or []
    if not songs:
        raise SystemExit("Bibliothèque vide : library/index.json ne contient aucune chanson.")

    auto_env = os.environ.get("AUTO_ALIGN", "1").strip().lower() not in ("0", "false", "no", "non", "")
    want_align = (args.auto_align if args.auto_align is not None else auto_env) and not args.no_auto_align

    ids = [x.strip() for x in (args.ids or "").split(",") if x.strip()]
    if ids:
        selected = [s for s in songs if s.get("id") in ids]
    elif args.all:
        selected = list(songs)
    else:
        selected = []
        for s in songs:
            data, q = load_current(root, s)
            has_word = bool((data or {}).get("hasWordSync", s.get("hasWordSync")))
            if data is None or is_weak(has_word, q):
                selected.append(s)
    if args.limit and args.limit > 0:
        selected = selected[: args.limit]
    if not selected:
        log("Aucune chanson à réparer (toutes les paroles sont déjà bonnes).")
        report = summary_table([])
        write_summary(report)
        return

    log(f"Chansons à traiter : {len(selected)} — alignement local : {'oui' if want_align else 'non'} (modèle {args.model})")
    rows = []
    index_changed = False
    for n, song in enumerate(selected, 1):
        sid = song["id"]
        title = song.get("title") or sid
        artist = song.get("artist") or ""
        duration = song.get("duration")
        log(f"\n[{n}/{len(selected)}] {title} — {artist} ({sid})")
        cur_data, cur_q = load_current(root, song)
        cur_word = bool((cur_data or {}).get("hasWordSync", song.get("hasWordSync")))
        if cur_data is not None:
            cur_q = evaluate_lyrics(cur_data.get("lines") or [], cur_word, duration)
        before_q = cur_q if cur_data is not None else evaluate_lyrics([], cur_word, duration)
        row = {
            "id": sid,
            "title": title,
            "artist": artist,
            "before": before_q,
            "hasWordSync": cur_word,
            "source": (cur_data or {}).get("source") or song.get("lyricsSource"),
            "status": "",
        }

        chosen, err = choose_for_song(song, args.source)
        if chosen is None:
            row["after"] = before_q
            row["status"] = f"échec : {err}"
            rows.append(row)
            log("  ", row["status"])
            continue

        new_q = chosen.get("quality") or evaluate_lyrics(chosen.get("lines") or [], bool(chosen.get("hasWordSync")), duration)
        align_err = ""

        # Auto-alignement local sur la voix isolée si le mot-à-mot manque ou si le score est faible.
        need_align = want_align and (not chosen.get("hasWordSync") or new_q.get("score", 0) < WEAK_SCORE)
        if need_align:
            src_lines = chosen.get("lines") or auto_align.lines_from_plain(chosen.get("plain") or "")
            if not src_lines:
                align_err = "aucun texte de paroles à aligner"
            elif not song.get("hasVocals", True):
                align_err = "chanson sans piste voix"
            else:
                with tempfile.TemporaryDirectory() as td:
                    vocals = Path(td) / f"{sid}.vocals.mp3"
                    ok, derr = download_vocals(sid, vocals)
                    if not ok:
                        align_err = derr
                    else:
                        aligned, astats, aerr = auto_align.align_file(
                            src_lines, str(vocals), model_size=args.model, language=args.language or None
                        )
                        if aligned:
                            chosen["lines"] = aligned
                            chosen["plain"] = ""
                            chosen["hasLyrics"] = True
                            chosen["hasWordSync"] = True
                            chosen["alignedBy"] = "faster-whisper"
                            new_q = evaluate_lyrics(aligned, True, duration)
                            chosen["quality"] = new_q
                            log(
                                "  Auto-alignement : %s/%s mots reconnus (modèle %s), score %s (%s)"
                                % (astats.get("matched"), astats.get("lyric_words"), args.model, new_q.get("score"), new_q.get("grade"))
                            )
                        else:
                            align_err = aerr or "alignement incertain"
            if align_err:
                log("  Auto-alignement non appliqué :", align_err)

        # Garde le nouveau résultat seulement s'il est meilleur (ou forcé), sauf s'il n'y avait rien.
        improved = cur_data is None or (
            (bool(chosen.get("hasWordSync")) and not cur_word)
            or new_q.get("score", 0) > before_q.get("score", 0) + 0.5
        )
        keep_new = bool(args.force or improved)
        drop_note = ""
        if keep_new and args.max_drop is not None and cur_data is not None:
            drop = float(before_q.get("score") or 0) - float(new_q.get("score") or 0)
            if drop > args.max_drop + 1e-9:
                keep_new = False
                drop_note = (
                    f" ; nouveau trop dégradé : {new_q.get('score')} < {before_q.get('score')} - {args.max_drop:g}"
                )
        if keep_new:
            row["after"] = new_q
            row["hasWordSync"] = bool(chosen.get("hasWordSync"))
            row["source"] = chosen.get("source")
            row["alignedBy"] = chosen.get("alignedBy")
            row["status"] = "mis à jour"
            if chosen.get("alignedBy"):
                row["status"] += " + aligné localement"
            if align_err:
                row["status"] += f" (alignement : {align_err})"
            if not args.dry_run:
                lyrics_dir.mkdir(parents=True, exist_ok=True)
                payload = {
                    "source": chosen.get("source"),
                    "matchedTrack": chosen.get("matchedTrack"),
                    "matchedArtist": chosen.get("matchedArtist"),
                    "hasLyrics": bool(chosen.get("hasLyrics")),
                    "hasWordSync": bool(chosen.get("hasWordSync")),
                    "lines": chosen.get("lines") or [],
                    "plain": chosen.get("plain") or "",
                    "quality": new_q,
                }
                for k in ("lrclibId", "lrcredIsrc", "lyricsOvhId", "alignedBy"):
                    if chosen.get(k):
                        payload[k] = chosen[k]
                (lyrics_dir / f"{sid}.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                for field in ("lyricsAlignedBy",):
                    song.pop(field, None)
                song["hasLyrics"] = bool(chosen.get("hasLyrics"))
                song["hasWordSync"] = bool(chosen.get("hasWordSync"))
                song["lyricsSource"] = chosen.get("source")
                song["lyricsQuality"] = new_q.get("score")
                song["lyricsGrade"] = new_q.get("grade")
                if chosen.get("alignedBy"):
                    song["lyricsAlignedBy"] = chosen["alignedBy"]
                index_changed = True
            log(f"  Retenu : {row['source']} — score {new_q.get('score')} ({new_q.get('grade')}), mot-à-mot={row['hasWordSync']}")
        else:
            row["after"] = before_q
            row["status"] = f"inchangée (score actuel {before_q.get('score')} ≥ nouveau {new_q.get('score')})"
            row["status"] += drop_note
            row["newSource"] = chosen.get("source")
            if align_err:
                row["status"] += f" ; alignement : {align_err}"
            # Même sans remplacer les paroles, complète les métadonnées de qualité/source dans l'index
            # (les chansons construites avant cette version n'ont pas encore lyricsQuality/lyricsGrade).
            if cur_data is not None and not args.dry_run:
                cur_source = cur_data.get("source") or song.get("lyricsSource")
                cur_align = cur_data.get("alignedBy") or song.get("lyricsAlignedBy")
                updates = {
                    "hasLyrics": bool(cur_data.get("hasLyrics", song.get("hasLyrics", True))),
                    "hasWordSync": cur_word,
                    "lyricsSource": cur_source,
                    "lyricsQuality": before_q.get("score"),
                    "lyricsGrade": before_q.get("grade"),
                }
                if cur_align:
                    updates["lyricsAlignedBy"] = cur_align
                for k, v in updates.items():
                    if song.get(k) != v:
                        song[k] = v
                        index_changed = True
                if not cur_data.get("quality"):
                    cur_data["quality"] = before_q
                    (lyrics_dir / f"{sid}.json").write_text(json.dumps(cur_data, ensure_ascii=False), encoding="utf-8")
            log("  ", row["status"])
        rows.append(row)

    if index_changed and not args.dry_run:
        idx["updatedAt"] = stamp()
        index_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    report = summary_table(rows)
    weak_after = [
        r for r in rows if (not r.get("hasWordSync")) or ((r.get("after") or {}).get("score", 0) < WEAK_SCORE)
    ]
    header = f"### Réparation des paroles ({stamp()})\n\n"
    footer = ""
    if weak_after:
        footer += "\n**Encore faibles après réparation :** " + ", ".join(
            f"`{r['id']}` ({r.get('after', {}).get('score')}, {r.get('after', {}).get('grade')})" for r in weak_after
        ) + "\n"
    else:
        footer += "\nToutes les chansons traitées ont maintenant un mot-à-mot de bonne qualité.\n"
    if args.source == "lrc.red":
        switched = [r for r in rows if str(r.get("status") or "").startswith("mis à jour") and r.get("source") == "lrc.red"]
        kept = [r for r in rows if r not in switched]
        footer += f"\n**Titres passés sur lrc.red : {len(switched)} / {len(rows)}**\n"
        if kept:
            footer += "\n**Titres gardés sur leur ancienne source :**\n" + "".join(
                f"- `{r['id']}` — {r.get('title')} : {r.get('status')}\n" for r in kept
            )
    text = header + report + footer
    log("\n" + text)
    if not args.dry_run:
        write_summary(text)


def write_summary(text: str):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    try:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")
    except OSError:
        pass


if __name__ == "__main__":
    main()
