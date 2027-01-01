#!/usr/bin/env python3
"""Tests unitaires des outils de paroles (score de qualité, choix, alignement local).

Lancer : python3 scripts/test_lyrics_tools.py
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import auto_align  # noqa: E402
import build_song as bs  # noqa: E402
from lyrics_quality import evaluate_lyrics, is_weak  # noqa: E402


def word_yaml(offset_ms: int = 0) -> str:
    """Petit fichier lyricsfile YAML mot-à-mot valide (2 lignes)."""
    return f"""lines:
  - text: "Bonjour tout le monde"
    start_ms: {1000 + offset_ms}
    end_ms: {3000 + offset_ms}
    words:
      - text: "Bonjour "
        start_ms: {1000 + offset_ms}
        end_ms: {1800 + offset_ms}
      - text: "tout "
        start_ms: {1800 + offset_ms}
        end_ms: {2200 + offset_ms}
      - text: "monde "
        start_ms: {2200 + offset_ms}
        end_ms: {3000 + offset_ms}
  - text: "Ce soir on chante"
    start_ms: {5000 + offset_ms}
    end_ms: {8000 + offset_ms}
    words:
      - text: "Ce "
        start_ms: {5000 + offset_ms}
        end_ms: {5300 + offset_ms}
      - text: "soir "
        start_ms: {5300 + offset_ms}
        end_ms: {6000 + offset_ms}
      - text: "on "
        start_ms: {6000 + offset_ms}
        end_ms: {6300 + offset_ms}
      - text: "chante "
        start_ms: {6300 + offset_ms}
        end_ms: {8000 + offset_ms}
"""


def lrc(offset: float = 0.0) -> str:
    return f"[00:{1 + offset:05.2f}]Bonjour tout le monde\n[00:{5 + offset:05.2f}]Ce soir on chante\n"


class QualityTests(unittest.TestCase):
    def test_word_sync_good_is_excellent(self):
        lines, ws = bs._parse_candidate({"hasWordSync": True, "lyricsfile": word_yaml()}, want_words=True)
        q = evaluate_lyrics(lines, ws, 12.0)
        self.assertTrue(ws)
        self.assertGreaterEqual(q["score"], 85, q)
        self.assertEqual(q["grade"], "excellent")
        self.assertFalse(is_weak(True, q))

    def test_line_by_line_is_medium(self):
        lines = bs.parse_lrc(lrc())
        q = evaluate_lyrics(lines, False, 12.0)
        self.assertGreaterEqual(q["score"], 50)
        self.assertLess(q["score"], 70, q)
        self.assertEqual(q["grade"], "moyen")
        self.assertTrue(is_weak(False, q))

    def test_empty_is_weak(self):
        q = evaluate_lyrics([], False, 12.0)
        self.assertEqual(q["score"], 0)
        self.assertEqual(q["grade"], "faible")

    def test_odd_words_penalty(self):
        lines, ws = bs._parse_candidate({"hasWordSync": True, "lyricsfile": word_yaml()}, want_words=True)
        good = evaluate_lyrics(lines, ws, 12.0)["score"]
        bad_lines = [dict(lines[0])]
        bad_lines[0]["words"] = [
            {"text": "Bonjour", "start": 1.0, "end": 1.02},  # trop court
            {"text": "tout", "start": 1.02, "end": 4.5},  # trop long
            {"text": "monde", "start": 4.5, "end": 5.0},
        ]
        bad = evaluate_lyrics(bad_lines, True, 12.0)["score"]
        self.assertLess(bad, good)


class ChooseTests(unittest.TestCase):
    def test_word_sync_beats_line_by_line_even_from_lrc_red(self):
        cands = [
            {"provider": "lrclib", "id": 1, "trackName": "T", "artistName": "A", "duration": 12.0, "syncedLyrics": lrc(), "hasWordSync": False},
            {"provider": "lrc.red", "id": "ISRC1", "trackName": "T", "artistName": "A", "duration": 12.0, "lyricsfile": word_yaml(), "hasWordSync": True},
        ]
        res = bs.choose_lyrics(cands, 12.0)
        self.assertEqual(res["source"], "lrc.red")
        self.assertTrue(res["hasWordSync"])
        self.assertGreaterEqual(res["quality"]["score"], 85)

    def test_lrclib_word_sync_priority_over_lrc_red(self):
        cands = [
            {"provider": "lrc.red", "id": "ISRC1", "trackName": "T", "artistName": "A", "duration": 12.0, "lyricsfile": word_yaml(50), "hasWordSync": True},
            {"provider": "lrclib", "id": 2, "trackName": "T", "artistName": "A", "duration": 12.0, "lyricsfile": word_yaml(100), "hasWordSync": True},
        ]
        res = bs.choose_lyrics(cands, 12.0)
        self.assertEqual(res["source"], "lrclib")

    def test_best_quality_wins_within_provider(self):
        # Même durée (écart nul) : le candidat 2 a des mots de durée aberrante, le 1 est propre.
        bad = word_yaml(20).replace('end_ms: 1820', 'end_ms: 4620').replace('end_ms: 3020', 'end_ms: 6220').replace('end_ms: 8020', 'end_ms: 8820')
        cands = [
            {"provider": "lrclib", "id": 2, "trackName": "T", "artistName": "A", "duration": 12.0, "lyricsfile": bad, "hasWordSync": True},
            {"provider": "lrclib", "id": 1, "trackName": "T", "artistName": "A", "duration": 12.0, "lyricsfile": word_yaml(20), "hasWordSync": True},
        ]
        res = bs.choose_lyrics(cands, 12.0)
        self.assertEqual(res["lrclibId"], 1)
        self.assertGreater(res["quality"]["score"], 85)

    def test_plain_text_last_resort_lyricsovh(self):
        cands = [
            {"provider": "lyrics.ovh", "id": "lo", "trackName": "T", "artistName": "A", "duration": 12.0, "plainLyrics": "Bonjour tout le monde\nCe soir on chante"},
        ]
        res = bs.choose_lyrics(cands, 12.0)
        self.assertEqual(res["source"], "lyrics.ovh")
        self.assertFalse(res["hasWordSync"])
        self.assertEqual(res["plain"].splitlines()[0], "Bonjour tout le monde")

    def test_synced_line_beats_plain(self):
        cands = [
            {"provider": "lyrics.ovh", "id": "lo", "trackName": "T", "artistName": "A", "duration": 12.0, "plainLyrics": "Bonjour"},
            {"provider": "lrclib", "id": 3, "trackName": "T", "artistName": "A", "duration": 12.0, "syncedLyrics": lrc(), "hasWordSync": False},
        ]
        res = bs.choose_lyrics(cands, 12.0)
        self.assertEqual(res["source"], "lrclib")
        self.assertTrue(res["hasLyrics"])


class AutoAlignTests(unittest.TestCase):
    def test_align_simple(self):
        lines = [{"text": "Bonjour tout le monde", "start": 0, "end": 0, "words": None}, {"text": "Ce soir on chante", "start": 0, "end": 0, "words": None}]
        asr = [
            {"word": "bonjour", "start": 1.0, "end": 1.5},
            {"word": "tout", "start": 1.5, "end": 1.8},
            {"word": "le", "start": 1.8, "end": 1.95},
            {"word": "monde", "start": 1.95, "end": 2.5},
            {"word": "ce", "start": 4.0, "end": 4.2},
            {"word": "soir", "start": 4.2, "end": 4.7},
            {"word": "on", "start": 4.7, "end": 4.9},
            {"word": "chante", "start": 4.9, "end": 5.4},
        ]
        out, stats = auto_align.align_words_to_lyrics(lines, asr)
        self.assertIsNotNone(out, stats)
        self.assertEqual(len(out), 2)
        self.assertEqual([w["text"] for w in out[0]["words"]], ["Bonjour", "tout", "le", "monde"])
        self.assertAlmostEqual(out[0]["start"], 1.0, delta=0.05)
        self.assertAlmostEqual(out[1]["start"], 4.0, delta=0.05)
        self.assertAlmostEqual(out[1]["end"], 5.4, delta=0.05)
        self.assertGreaterEqual(stats["match_ratio"], 0.9)

    def test_align_with_extra_asr_words_and_missing_lyric_word(self):
        lines = [{"text": "Bonjour tout le monde", "start": 0, "end": 0, "words": None}]
        asr = [
            {"word": "eh", "start": 0.5, "end": 0.7},
            {"word": "bonjour", "start": 1.0, "end": 1.5},
            {"word": "le", "start": 1.5, "end": 1.8},
            {"word": "monde", "start": 1.9, "end": 2.4},
        ]
        out, stats = auto_align.align_words_to_lyrics(lines, asr)
        self.assertIsNotNone(out, stats)
        ws = out[0]["words"]
        self.assertEqual(len(ws), 4)
        # « tout » n'a pas été entendu : il est interpolé entre « bonjour » et « le ».
        self.assertGreaterEqual(ws[1]["start"], ws[0]["end"] - 0.001)
        self.assertLessEqual(ws[1]["end"], ws[2]["start"] + 0.001)

    def test_align_rejects_unrelated_text(self):
        lines = [{"text": "Bonjour tout le monde", "start": 0, "end": 0, "words": None}]
        asr = [{"word": "completely", "start": 1.0, "end": 1.5}, {"word": "different", "start": 1.5, "end": 2.0}]
        out, stats = auto_align.align_words_to_lyrics(lines, asr)
        self.assertIsNone(out)
        self.assertIn("reason", stats)

    def test_lines_from_plain(self):
        lines = auto_align.lines_from_plain("Ligne une\n\nLigne deux")
        self.assertEqual([l["text"] for l in lines], ["Ligne une", "Ligne deux"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
