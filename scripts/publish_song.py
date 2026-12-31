#!/usr/bin/env python3
"""Publie une chanson préparée : MP3 en asset de release + paroles et index dans le dépôt.

Variables : SONG_ID, OUT_DIR (défaut « out »), GITHUB_REPOSITORY.
"""
from __future__ import annotations

import json
import os
import random
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

OUT = Path(os.environ.get("OUT_DIR", "out"))
REPO = os.environ.get("GITHUB_REPOSITORY", "Fifoudu388/karaoke-maison")
LIB = Path("library")


def run(cmd, check=True, capture=False):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    p = subprocess.run([str(c) for c in cmd], text=True, capture_output=capture)
    if not capture:
        if p.stdout:
            print(p.stdout[-1500:])
        if p.stderr:
            print(p.stderr[-1500:], file=sys.stderr)
    if check and p.returncode != 0:
        raise RuntimeError(f"commande échouée ({p.returncode}) : {' '.join(str(c) for c in cmd[:3])}")
    return p


def main():
    song_id = os.environ["SONG_ID"].strip()
    meta = json.loads((OUT / "meta.json").read_text(encoding="utf-8"))
    lyrics = (OUT / f"{song_id}.json").read_text(encoding="utf-8")
    mp3 = OUT / f"{song_id}.mp3"
    if not mp3.exists():
        raise SystemExit("MP3 manquant dans " + str(OUT))
    # Piste voix guide (facultative) : publiée avec la chanson sous <id>.vocals.mp3
    vocals = OUT / f"{song_id}.vocals.mp3"
    if meta.get("hasVocals") and not vocals.exists():
        raise SystemExit("Piste voix annoncée mais absente de " + str(OUT))
    assets = [mp3] + ([vocals] if vocals.exists() else [])
    if vocals.exists():
        meta["hasVocals"] = True
        meta["vocalsFile"] = f"{song_id}.vocals.mp3"
        meta["vocalsSizeBytes"] = vocals.stat().st_size
    else:
        meta["hasVocals"] = False
        meta.pop("vocalsFile", None)
        meta.pop("vocalsSizeBytes", None)

    env = dict(os.environ)
    env.setdefault("GH_TOKEN", os.environ.get("GITHUB_TOKEN", ""))

    # 1. Release « library » : on crée la release si besoin puis on envoie le MP3
    v = subprocess.run(["gh", "release", "view", "library", "--repo", REPO], capture_output=True, text=True, env=env)
    if v.returncode != 0:
        subprocess.run(
            ["gh", "release", "create", "library", "--repo", REPO, "--title", "Bibliothèque karaoké",
             "--notes", "Instrumentaux et paroles de la bibliothèque karaoké (générés automatiquement).",
             "--latest=false"],
            check=False, env=env,
        )
    for asset in assets:
        for attempt in range(4):
            up = subprocess.run(["gh", "release", "upload", "library", str(asset), "--repo", REPO, "--clobber"],
                                text=True, capture_output=True, env=env)
            if up.returncode == 0:
                break
            print(up.stderr[-500:], file=sys.stderr, flush=True)
            time.sleep(4 + attempt * 3)
        else:
            raise SystemExit(f"Échec de l'envoi de {asset.name} vers la release")

    # 2. Index + paroles dans le dépôt (avec réessais en cas de course entre jobs)
    (LIB / "lyrics").mkdir(parents=True, exist_ok=True)
    for attempt in range(10):
        run(["git", "fetch", "origin", "main"])
        run(["git", "reset", "--hard", "FETCH_HEAD"])
        (LIB / "lyrics" / f"{song_id}.json").write_text(lyrics, encoding="utf-8")
        idx_path = LIB / "index.json"
        try:
            idx = json.loads(idx_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            idx = {"version": 1, "songs": []}
        songs = [s for s in idx.get("songs", []) if s.get("id") != song_id]
        songs.append(meta)
        songs.sort(key=lambda s: s.get("addedAt", ""))
        idx = {"version": 1, "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "songs": songs}
        idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        run(["git", "add", "library"])
        c = subprocess.run(["git", "diff", "--cached", "--quiet"])
        if c.returncode != 0:
            run(["git", "-c", "user.name=Bibliothèque karaoké", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                 "commit", "-m", f"Bibliothèque : {meta.get('title')} — {meta.get('artist')}"])
        push = subprocess.run(["git", "push", "origin", "HEAD:main"], capture_output=True, text=True)
        if push.returncode == 0:
            print(f"Publié : {song_id} ({meta.get('title')} — {meta.get('artist')})", flush=True)
            return
        print("Push refusé, nouvelle tentative :", push.stderr.strip()[-200:], flush=True)
        time.sleep(2 + random.random() * 4)
    raise SystemExit("Impossible de pousser l'index après plusieurs tentatives")


if __name__ == "__main__":
    main()
