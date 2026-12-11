"""Regressions for jargon reaching the study through scripted and generated lines."""
import unittest
from pathlib import Path

from server import _JARGON, spoken_line


class DialogueTests(unittest.TestCase):
    def test_scripted_content_uses_the_same_language_rules_as_live_speech(self):
        static = Path(__file__).parent / "static"
        for name in ("content.js", "dialogue.json"):
            with self.subTest(source=name):
                matches = _JARGON.findall((static / name).read_text(encoding="utf-8"))
                self.assertEqual(matches, [])

    def test_known_bad_phrases_fall_back_before_speech(self):
        fallback = "How would you make money?"
        for phrase in ("blockchain-based synergy layers", "monetise student engagement",
                       "freemium", "reverse-subscription", "CAC-to-LTV ratio"):
            with self.subTest(phrase=phrase):
                line = f"How would you explain {phrase}?"
                self.assertEqual(spoken_line(line, fallback, 15, question=True), fallback)
