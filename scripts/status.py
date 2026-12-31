#!/usr/bin/env python3
"""Écrit library/status/<id>.json dans le dépôt pour suivre la préparation d'une chanson.

Modes : building, auto (publishing si out/meta.json existe, sinon error), publishing, ready, a_fournir, error.
Ne fait jamais échouer le job.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

OUT = Path(os.environ.get("OUT_DIR", "out"))
STATUS_DIR = Path("library/status")


def read_error() -> str:
    log = Path("build.log")
    msg = ""
    if log.exists():
        lines = [l.strip() for l in log.read_text(encoding="utf-8", errors="replace").splitlines() if l.strip()]
        for l in reversed(lines):
            low = l.lower()
            if "erreur" in low or "error" in low or "exception" in low:
                msg = l
                break
        if not msg and lines:
            msg = lines[-1]
    msg = msg.replace("\x1b", "").replace("ERREUR:", "").strip()[:400]
    return msg or "La préparation a échoué (voir l'onglet Actions du dépôt)."


def upsert_status(song_id: str, payload: dict) -> bool:
    rel = f"library/status/{song_id}.json"
    for _ in range(10):
        subprocess.run(["git", "fetch", "origin", "main"], capture_output=True)
        subprocess.run(["git", "reset", "--hard", "FETCH_HEAD"], capture_output=True, check=True)
        STATUS_DIR.mkdir(parents=True, exist_ok=True)
        Path(rel).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        subprocess.run(["git", "add", rel], check=True)
        c = subprocess.run(["git", "diff", "--cached", "--quiet"])
        if c.returncode != 0:
            subprocess.run(
                [
                    "git", "-c", "user.name=Bibliothèque karaoké",
                    "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                    "commit", "-m", f"Statut : {song_id} — {payload['status']}",
                ],
                capture_output=True, check=True,
            )
        p = subprocess.run(["git", "push", "origin", "HEAD:main"], text=True, capture_output=True)
        if p.returncode == 0:
            return True
        time.sleep(1 + random.random() * 3)
    return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", required=True, choices=["building", "auto", "publishing", "ready", "a_fournir", "error"])
    ap.add_argument("--message", default="")
    a = ap.parse_args()
    song_id = os.environ.get("SONG_ID", "").strip()
    if not song_id:
        return
    payload: dict = {"id": song_id, "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    if a.mode == "auto":
        if (OUT / "meta.json").exists():
            payload["status"] = "publishing"
        else:
            payload["status"] = "error"
            payload["message"] = read_error()
    else:
        payload["status"] = a.mode
        if a.mode in ("error", "a_fournir"):
            payload["message"] = a.message or read_error()
    try:
        ok = upsert_status(song_id, payload)
        print("Statut publié :", json.dumps(payload, ensure_ascii=False), "" if ok else "(push impossible)")
    except Exception as e:  # noqa: BLE001
        print("Statut non publié :", e, file=sys.stderr)


if __name__ == "__main__":
    main()
