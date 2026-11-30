#!/usr/bin/env python3
"""Generate the built-in Japanese Essentials sample .apkg using official Anki (26.9.4)."""

from __future__ import annotations

import io
import math
import struct
import tempfile
import wave
import zlib
from pathlib import Path

import anki.lang
from anki.collection import Collection
from anki.generic_pb2 import Empty
from anki.import_export_pb2 import ExportAnkiPackageOptions, ExportLimit

MAX_SAMPLE_BYTES = 100 * 1024  # 100 KiB


def make_sunlight_png() -> bytes:
    """Create a minimal 16x16 RGBA PNG depicting warm sunlight through green leaves."""
    width, height = 16, 16
    rows: list[bytes] = []
    for y in range(height):
        row = bytearray([0])  # filter type 0
        for x in range(width):
            dist = math.hypot(x - 7.5, y - 7.5)
            if dist < 4.5:
                # Warm golden sunlight center
                row.extend((244, 224, 120, 255))
            elif (x + y) % 3 == 0:
                # Soft leaf highlight
                row.extend((92, 146, 62, 255))
            else:
                # Deep forest green
                row.extend((46, 94, 48, 255))
        rows.append(bytes(row))

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"".join(rows))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )


def make_tone_wav(duration_sec: float = 0.25, freq_hz: float = 523.25) -> bytes:
    """Create a short 16-bit mono PCM WAV chime in memory."""
    sample_rate = 8000
    num_frames = int(sample_rate * duration_sec)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(num_frames):
            env = min(1.0, i / 160.0) * max(0.0, 1.0 - (i / num_frames))
            sample = int(8000 * env * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
            frames.extend(struct.pack("<h", sample))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def review_next_card(col: Collection, rating: int = 3) -> None:
    queued = col.sched.get_queued_cards(fetch_limit=10)
    assert len(queued.cards) > 0, "Expected queued cards to review"
    card = col.get_card(queued.cards[0].card.id)
    card.start_timer()
    col.sched.answer_card(
        col.sched.build_answer(
            card=card,
            states=queued.cards[0].states,
            rating=rating,
        )
    )


def generate_sample_deck(out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    anki.lang.set_lang("en")

    with tempfile.TemporaryDirectory(prefix="anki-sample-gen-") as tmp:
        col = Collection(str(Path(tmp) / "collection.anki2"))
        try:
            col.set_config("fsrs", True)
            dconf = col.decks.get_config(1)
            assert dconf is not None
            dconf["name"] = "Japanese Study Preset"
            dconf["desiredRetention"] = 0.90
            dconf["fsrsParams5"] = [
                0.40255, 1.18385, 3.173, 15.69105, 7.1949,
                0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
                1.01925, 1.9395, 0.11, 0.29605, 2.2698,
                0.2315, 2.9898, 0.51655, 0.6621,
            ]
            col.decks.save(dconf)

            vocab_did = col.decks.id("Japanese Essentials::Vocabulary")
            grammar_did = col.decks.id("Japanese Essentials::Grammar & Cloze")
            for did in (vocab_did, grammar_did):
                deck_obj = col.decks.get(did)
                assert deck_obj is not None
                col.decks.set_config_id_for_deck_dict(deck_obj, dconf["id"])
                col.decks.save(deck_obj)

            col.media.write_data("komorebi-sunlight.png", make_sunlight_png())
            col.media.write_data("komorebi-reading.wav", make_tone_wav())

            nt_basic = col.models.by_name("Basic")
            nt_reversed = col.models.by_name("Basic (and reversed card)")
            nt_opt_rev = col.models.by_name("Basic (optional reversed card)")
            nt_cloze = col.models.by_name("Cloze")
            assert nt_basic and nt_reversed and nt_opt_rev and nt_cloze

            # 1. Basic with image + sound media
            n1 = col.new_note(nt_basic)
            n1["Front"] = '木漏れ日 (komorebi) <img src="komorebi-sunlight.png"> [sound:komorebi-reading.wav]'
            n1["Back"] = "Sunlight filtering through the leaves of trees."
            n1.tags = ["nature", "jlpt-n2", "demo"]
            col.add_note(n1, vocab_did)

            # 2. Basic with HTML span
            n2 = col.new_note(nt_basic)
            n2["Front"] = "食べる (たべる)"
            n2["Back"] = 'to eat <span class="pos">(ichidan verb)</span>'
            n2.tags = ["jlpt-n5", "verb"]
            col.add_note(n2, vocab_did)

            # 3. Basic cultural vocabulary
            n3 = col.new_note(nt_basic)
            n3["Front"] = "積ん読 (つんどく)"
            n3["Back"] = "Buying books and letting them pile up unread."
            n3.tags = ["reading", "culture"]
            col.add_note(n3, vocab_did)

            # 4. Basic (and reversed card)
            n4 = col.new_note(nt_reversed)
            n4["Front"] = "ありがとう"
            n4["Back"] = "Thank you"
            n4.tags = ["jlpt-n5", "greetings"]
            col.add_note(n4, vocab_did)

            # 5. Basic (and reversed card) idiom
            n5 = col.new_note(nt_reversed)
            n5["Front"] = "一期一会 (いちごいちえ)"
            n5["Back"] = "Once-in-a-lifetime encounter; treasure every meeting."
            n5.tags = ["idiom", "culture"]
            col.add_note(n5, vocab_did)

            # 6. Basic (optional reversed card) with Add Reverse = "y"
            n6 = col.new_note(nt_opt_rev)
            n6["Front"] = "おはようございます"
            n6["Back"] = "Good morning (polite)"
            n6["Add Reverse"] = "y"
            n6.tags = ["jlpt-n5", "greetings"]
            col.add_note(n6, vocab_did)

            # 7. Cloze note in Grammar & Cloze
            n7 = col.new_note(nt_cloze)
            n7["Text"] = (
                "In Japanese, {{c1::は::topic marker}} marks the topic while "
                "{{c2::が::subject marker}} marks the grammatical subject."
            )
            n7["Back Extra"] = "Particles are core to Japanese sentence structure."
            n7.tags = ["grammar", "jlpt-n5"]
            col.add_note(n7, grammar_did)

            # 8. Basic with intentionally missing media references for Deck Inspector demo
            n8 = col.new_note(nt_basic)
            n8["Front"] = '傘 (かさ) [sound:missing-kasa-audio.mp3] <img src="missing-umbrella-sketch.png">'
            n8["Back"] = "umbrella (references two missing media files so you can test the Deck Inspector audit)"
            n8.tags = ["jlpt-n5", "missing-media-demo"]
            col.add_note(n8, vocab_did)

            col.decks.select(vocab_did)
            review_next_card(col, rating=3)
            review_next_card(col, rating=3)

            col.export_anki_package(
                out_path=str(out_path),
                options=ExportAnkiPackageOptions(
                    with_scheduling=True,
                    with_deck_configs=True,
                    with_media=True,
                    legacy=False,
                ),
                limit=ExportLimit(whole_collection=Empty()),
            )
        finally:
            col.close()

    size = out_path.stat().st_size
    assert size < MAX_SAMPLE_BYTES, f"Sample deck too large: {size} bytes (limit {MAX_SAMPLE_BYTES})"
    print(f"Generated {out_path} ({size} bytes)")


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    generate_sample_deck(root / "public" / "samples" / "japanese-essentials.apkg")
