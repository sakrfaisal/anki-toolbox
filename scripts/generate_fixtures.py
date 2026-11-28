#!/usr/bin/env python3
"""Generate reproducible .apkg fixtures using official headless Anki (26.9.4)."""

from __future__ import annotations

import os
import struct
import tempfile
import wave
import zipfile
import zlib
from pathlib import Path

from anki.collection import Collection
from anki.generic_pb2 import Empty
from anki.import_export_pb2 import ExportAnkiPackageOptions, ExportLimit


def make_minimal_png() -> bytes:
    """Create a valid 8x8 RGBA PNG in memory without external dependencies."""
    width, height = 8, 8
    raw_rows = b"".join(
        b"\x00" + (b"\x20\x4e\xba\xff" * width) for _ in range(height)
    )

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )


def make_minimal_wav(tmp_dir: Path) -> bytes:
    """Create a valid short PCM WAV file in memory."""
    wav_path = tmp_dir / "tone.wav"
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(8000)
        # 0.05s silence/low tone (400 samples)
        wf.writeframes(b"\x00\x00" * 400)
    return wav_path.read_bytes()


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    fixtures_dir = root / "fixtures"
    fixtures_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="anki-poc-gen-") as tmp:
        tmp_path = Path(tmp)
        col_path = tmp_path / "collection.anki2"
        col = Collection(str(col_path))
        try:
            # Enable FSRS on the collection and configure a known preset
            col.set_config("fsrs", True)
            dconf = col.decks.get_config(1)
            assert dconf is not None
            dconf["name"] = "PoC FSRS Preset"
            dconf["desiredRetention"] = 0.90
            # Set explicit FSRS-5/6 weights so preset is deterministic and non-default
            dconf["fsrsParams5"] = [
                0.40255, 1.18385, 3.173, 15.69105, 7.1949,
                0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
                1.01925, 1.9395, 0.11, 0.29605, 2.2698,
                0.2315, 2.9898, 0.51655, 0.6621,
            ]
            col.decks.save(dconf)

            # Create subdecks
            jp_deck_id = col.decks.id("Language::Japanese")
            es_deck_id = col.decks.id("Language::Spanish")
            for did in (jp_deck_id, es_deck_id):
                deck_obj = col.decks.get(did)
                assert deck_obj is not None
                col.decks.set_config_id_for_deck_dict(deck_obj, dconf["id"])
                col.decks.save(deck_obj)

            # Add Unicode-named media
            png_name = "café-絵.png"
            wav_name = "pronunciation-日本語.wav"
            col.media.write_data(png_name, make_minimal_png())
            col.media.write_data(wav_name, make_minimal_wav(tmp_path))

            basic_nt = col.models.by_name("Basic")
            assert basic_nt is not None
            cloze_nt = col.models.by_name("Cloze")
            assert cloze_nt is not None

            # Note 1: Stock Basic, media in Front, plain Back
            n1 = col.new_note(basic_nt)
            n1["Front"] = f'食べる <img src="{png_name}"> [sound:{wav_name}]'
            n1["Back"] = "to eat"
            n1.tags = ["jlpt-n5", "verb"]
            col.add_note(n1, jp_deck_id)

            # Note 2: Stock Basic, plain-text prefix + HTML/media suffix in Back
            n2 = col.new_note(basic_nt)
            n2["Front"] = "飲む"
            n2["Back"] = 'to drink <span class="pos">(ichidan/godan verb)</span>'
            n2.tags = ["jlpt-n5"]
            col.add_note(n2, jp_deck_id)

            # Note 3: Stock Basic in sibling subdeck
            n3 = col.new_note(basic_nt)
            n3["Front"] = "el libro"
            n3["Back"] = "the book"
            col.add_note(n3, es_deck_id)

            # Note 4: Unsupported note type (Cloze) in sibling subdeck
            n4 = col.new_note(cloze_nt)
            n4["Text"] = "{{c1::Hola}} means hello"
            n4["Back Extra"] = "greeting"
            col.add_note(n4, es_deck_id)

            # Review at least one card using real Anki scheduler API (FSRS)
            col.decks.select(jp_deck_id)
            queued = col.sched.get_queued_cards(fetch_limit=10)
            assert len(queued.cards) > 0, "Expected queued cards to review"
            first_card = col.get_card(queued.cards[0].card.id)
            first_card.start_timer()
            col.sched.answer_card(
                col.sched.build_answer(
                    card=first_card,
                    states=queued.cards[0].states,
                    rating=3,  # Good
                )
            )
            # Answer a second card with Easy (4)
            queued2 = col.sched.get_queued_cards(fetch_limit=10)
            if len(queued2.cards) > 0:
                second_card = col.get_card(queued2.cards[0].card.id)
                second_card.start_timer()
                col.sched.answer_card(
                    col.sched.build_answer(
                        card=second_card,
                        states=queued2.cards[0].states,
                        rating=3,  # Good
                    )
                )

            # 1. Modern APKG with media, scheduling, and deck presets
            col.export_anki_package(
                out_path=str(fixtures_dir / "modern-fsrs.apkg"),
                options=ExportAnkiPackageOptions(
                    with_scheduling=True,
                    with_deck_configs=True,
                    with_media=True,
                    legacy=False,
                ),
                limit=ExportLimit(whole_collection=Empty()),
            )

            # 2. Modern APKG without scheduling
            col.export_anki_package(
                out_path=str(fixtures_dir / "modern-no-sched.apkg"),
                options=ExportAnkiPackageOptions(
                    with_scheduling=False,
                    with_deck_configs=True,
                    with_media=True,
                    legacy=False,
                ),
                limit=ExportLimit(whole_collection=Empty()),
            )

            # 3. Legacy APKG (schema 11)
            col.export_anki_package(
                out_path=str(fixtures_dir / "legacy-v11.apkg"),
                options=ExportAnkiPackageOptions(
                    with_scheduling=True,
                    with_deck_configs=True,
                    with_media=True,
                    legacy=True,
                ),
                limit=ExportLimit(whole_collection=Empty()),
            )
        finally:
            col.close()

    # Reuse the Anki-exported schema 11 database in both pre-metadata layouts.
    with zipfile.ZipFile(fixtures_dir / "legacy-v11.apkg") as source:
        with zipfile.ZipFile(fixtures_dir / "legacy-anki21.apkg", "w", zipfile.ZIP_DEFLATED) as target:
            for name in source.namelist():
                if name != "meta":
                    target.writestr(name, source.read(name))
        with zipfile.ZipFile(fixtures_dir / "legacy-anki2.apkg", "w", zipfile.ZIP_DEFLATED) as target:
            for name in source.namelist():
                if name not in {"meta", "collection.anki2"}:
                    target.writestr(
                        "collection.anki2" if name == "collection.anki21" else name,
                        source.read(name),
                    )

    # 4. Corrupt / invalid fixtures
    (fixtures_dir / "corrupt-not-zip.apkg").write_bytes(b"NOT A ZIP ARCHIVE 12345")
    with zipfile.ZipFile(fixtures_dir / "corrupt-missing-col.apkg", "w") as zf:
        zf.writestr("meta", b"\x08\x03")
        zf.writestr("README.txt", "missing collection.anki21b")

    print("Generated fixtures:")
    for p in sorted(fixtures_dir.iterdir()):
        print(f"  {p.name}: {p.stat().st_size} bytes")


if __name__ == "__main__":
    main()
