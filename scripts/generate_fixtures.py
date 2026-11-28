#!/usr/bin/env python3
"""Generate reproducible .apkg fixtures using official headless Anki (26.9.4)."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sqlite3
import struct
import tempfile
import wave
import zipfile
import zlib
from contextlib import closing
from pathlib import Path

import zstandard as zstd
import anki.lang
from anki.collection import Collection
from anki.generic_pb2 import Empty
from anki import notetypes_pb2
from anki.import_export_pb2 import ExportAnkiPackageOptions, ExportLimit, MediaEntries

FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
MAX_ARCHIVE_BYTES = 50 * 1024 * 1024  # 52,428,800 bytes (PACKAGE_LIMITS.maxArchiveBytes)


def make_minimal_png(rgba: bytes = b"\x20\x4e\xba\xff") -> bytes:
    """Create a valid 8x8 RGBA PNG in memory without external dependencies."""
    width, height = 8, 8
    raw_rows = b"".join(b"\x00" + (rgba * width) for _ in range(height))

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


def make_minimal_wav(tmp_dir: Path, sample_word: bytes = b"\x00\x00", filename: str = "tone.wav") -> bytes:
    """Create a valid short PCM WAV file in memory."""
    wav_path = tmp_dir / filename
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(8000)
        wf.writeframes(sample_word * 400)
    return wav_path.read_bytes()


def make_incompressible_wav(payload_bytes: int, seed_label: str) -> bytes:
    """Build a valid PCM WAV whose sample payload is deterministic incompressible noise."""
    if payload_bytes < 44:
        payload_bytes = 44
    sample_bytes = (payload_bytes - 44) & ~1  # 16-bit mono -> even byte count
    pcm = hashlib.shake_256(seed_label.encode("utf-8")).digest(sample_bytes)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(8000)
        wf.writeframes(pcm)
    return buf.getvalue()


def write_deterministic_zip(out_path: Path, members: list[tuple[str, bytes]]) -> None:
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in members:
            info = zipfile.ZipInfo(name, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, data)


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


def generate_poc_fixtures(fixtures_dir: Path) -> None:
    """Generate the 7 preserved PoC baseline fixtures."""
    anki.lang.set_lang("en")
    with tempfile.TemporaryDirectory(prefix="anki-poc-gen-") as tmp:
        tmp_path = Path(tmp)
        col_path = tmp_path / "collection.anki2"
        col = Collection(str(col_path))
        try:
            col.set_config("fsrs", True)
            dconf = col.decks.get_config(1)
            assert dconf is not None
            dconf["name"] = "PoC FSRS Preset"
            dconf["desiredRetention"] = 0.90
            dconf["fsrsParams5"] = [
                0.40255, 1.18385, 3.173, 15.69105, 7.1949,
                0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
                1.01925, 1.9395, 0.11, 0.29605, 2.2698,
                0.2315, 2.9898, 0.51655, 0.6621,
            ]
            col.decks.save(dconf)

            jp_deck_id = col.decks.id("Language::Japanese")
            es_deck_id = col.decks.id("Language::Spanish")
            for did in (jp_deck_id, es_deck_id):
                deck_obj = col.decks.get(did)
                assert deck_obj is not None
                col.decks.set_config_id_for_deck_dict(deck_obj, dconf["id"])
                col.decks.save(deck_obj)

            png_name = "café-絵.png"
            wav_name = "pronunciation-日本語.wav"
            col.media.write_data(png_name, make_minimal_png())
            col.media.write_data(wav_name, make_minimal_wav(tmp_path))

            basic_nt = col.models.by_name("Basic")
            assert basic_nt is not None
            cloze_nt = col.models.by_name("Cloze")
            assert cloze_nt is not None

            n1 = col.new_note(basic_nt)
            n1["Front"] = f'食べる <img src="{png_name}"> [sound:{wav_name}]'
            n1["Back"] = "to eat"
            n1.tags = ["jlpt-n5", "verb"]
            col.add_note(n1, jp_deck_id)

            n2 = col.new_note(basic_nt)
            n2["Front"] = "飲む"
            n2["Back"] = 'to drink <span class="pos">(ichidan/godan verb)</span>'
            n2.tags = ["jlpt-n5"]
            col.add_note(n2, jp_deck_id)

            n3 = col.new_note(basic_nt)
            n3["Front"] = "el libro"
            n3["Back"] = "the book"
            col.add_note(n3, es_deck_id)

            n4 = col.new_note(cloze_nt)
            n4["Text"] = "{{c1::Hola}} means hello"
            n4["Back Extra"] = "greeting"
            col.add_note(n4, es_deck_id)

            col.decks.select(jp_deck_id)
            review_next_card(col, rating=3)
            review_next_card(col, rating=3)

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

    (fixtures_dir / "corrupt-not-zip.apkg").write_bytes(b"NOT A ZIP ARCHIVE 12345")
    write_deterministic_zip(
        fixtures_dir / "corrupt-missing-col.apkg",
        [
            ("meta", b"\x08\x03"),
            ("README.txt", b"missing collection.anki21b"),
        ],
    )


def extract_localized_stock_notetypes(langs: tuple[str, ...]) -> dict[str, dict[int, dict]]:
    """Open temporary collections per language to extract genuine Anki localized stock notetypes."""
    result: dict[str, dict[int, dict]] = {}
    try:
        for lang in langs:
            anki.lang.set_lang(lang)
            with tempfile.TemporaryDirectory(prefix=f"anki-lang-{lang}-") as td:
                c = Collection(str(Path(td) / "collection.anki2"))
                try:
                    by_kind: dict[int, dict] = {}
                    for nt in c.models.all():
                        kind = nt.get("originalStockKind")
                        if kind in (1, 2, 3, 5):
                            by_kind[int(kind)] = dict(nt)
                    result[lang] = by_kind
                finally:
                    c.close()
    finally:
        anki.lang.set_lang("en")
    return result


def generate_m1_fixtures(fixtures_dir: Path) -> None:
    """Generate M1 multi-format fixtures (.anki21b, .anki21, .anki2) and additional corrupt cases."""
    localized = extract_localized_stock_notetypes(("ar", "de", "ja"))
    anki.lang.set_lang("en")

    with tempfile.TemporaryDirectory(prefix="anki-m1-gen-") as tmp:
        tmp_path = Path(tmp)
        col = Collection(str(tmp_path / "collection.anki2"))
        try:
            col.set_config("fsrs", True)
            dconf = col.decks.get_config(1)
            assert dconf is not None
            dconf["name"] = "M1 FSRS Preset"
            dconf["desiredRetention"] = 0.90
            dconf["fsrsParams5"] = [
                0.40255, 1.18385, 3.173, 15.69105, 7.1949,
                0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
                1.01925, 1.9395, 0.11, 0.29605, 2.2698,
                0.2315, 2.9898, 0.51655, 0.6621,
            ]
            col.decks.save(dconf)

            deck_core = col.decks.id("M1::Core")
            deck_ar = col.decks.id("M1::Localized::Arabic")
            deck_de = col.decks.id("M1::Localized::German")
            deck_ja = col.decks.id("M1::Localized::Japanese")
            deck_cloze = col.decks.id("M1::Cloze")

            for did in (deck_core, deck_ar, deck_de, deck_ja, deck_cloze):
                deck_obj = col.decks.get(did)
                assert deck_obj is not None
                col.decks.set_config_id_for_deck_dict(deck_obj, dconf["id"])
                col.decks.save(deck_obj)

            # Deterministic media files (note: missing.png & missing.mp3 are intentionally omitted)
            col.media.write_data("café-絵.png", make_minimal_png(b"\x20\x4e\xba\xff"))
            col.media.write_data("front-diagram.png", make_minimal_png(b"\xd9\x4f\x2b\xff"))
            col.media.write_data(
                "pronunciation-日本語.wav",
                make_minimal_wav(tmp_path, b"\x00\x00", "pronunciation.wav"),
            )
            col.media.write_data(
                "back-audio.wav",
                make_minimal_wav(tmp_path, b"\x10\x00", "back_audio.wav"),
            )

            nt_basic = col.models.by_name("Basic")
            nt_reversed = col.models.by_name("Basic (and reversed card)")
            nt_opt_rev = col.models.by_name("Basic (optional reversed card)")
            nt_typing = col.models.by_name("Basic (type in the answer)")
            nt_cloze = col.models.by_name("Cloze")
            assert nt_basic and nt_reversed and nt_opt_rev and nt_typing and nt_cloze

            # Install localized stock notetypes (id=0 assigns new IDs in this Collection)
            loc_models: dict[str, dict[int, dict]] = {}
            for lang, by_kind in localized.items():
                loc_models[lang] = {}
                for kind, nt_dict in sorted(by_kind.items()):
                    copy_dict = dict(nt_dict)
                    copy_dict["id"] = 0
                    res = col.models.add_dict(copy_dict)
                    added = col.models.get(res.id)
                    assert added is not None
                    loc_models[lang][kind] = added

            # 1. Core Basic with HTML & media in BOTH Front and Back
            n = col.new_note(nt_basic)
            n["Front"] = '<b>食べる</b> <img src="front-diagram.png"> [sound:pronunciation-日本語.wav]'
            n["Back"] = '<i>to eat</i> <span class="pos">(verb)</span> <img src="café-絵.png"> [sound:back-audio.wav]'
            n.tags = ["m1-basic-media", "verb"]
            col.add_note(n, deck_core)

            # 2. Basic (and reversed card) — 2 cards (ord=0, 1); card(s) will be reviewed
            n = col.new_note(nt_reversed)
            n["Front"] = 'das Wasser <img src="café-絵.png">'
            n["Back"] = 'the water <span class="hint">(noun)</span>'
            n.tags = ["m1-reversed", "noun"]
            col.add_note(n, deck_core)

            # 3. Basic (optional reversed card) — Add Reverse populated (2 cards)
            n = col.new_note(nt_opt_rev)
            n["Front"] = "el árbol"
            n["Back"] = "the tree <em>(masculine)</em>"
            n["Add Reverse"] = "yes"
            n.tags = ["m1-opt-rev-on"]
            col.add_note(n, deck_core)

            # 4. Basic (optional reversed card) — Add Reverse empty (1 card)
            n = col.new_note(nt_opt_rev)
            n["Front"] = "la luna"
            n["Back"] = "the moon"
            n["Add Reverse"] = ""
            n.tags = ["m1-opt-rev-off"]
            col.add_note(n, deck_core)

            # 5. Missing media references (referenced in fields, absent from archive media)
            n = col.new_note(nt_basic)
            n["Front"] = 'missing image <img src="missing.png">'
            n["Back"] = "missing audio [sound:missing.mp3]"
            n.tags = ["m1-missing-media"]
            col.add_note(n, deck_core)

            # 6. Read-only stock type (type in the answer) for inspector / read-only checks
            n = col.new_note(nt_typing)
            n["Front"] = "Type the translation"
            n["Back"] = "answer"
            n.tags = ["m1-readonly-typing"]
            col.add_note(n, deck_core)

            # 7. Localized stock templates (ar, de, ja)
            loc_specs = [
                ("ar", deck_ar, 'كتاب <img src="café-絵.png">', "book <b>noun</b>", "قلم", "pen", "باب", "door", "1", "نافذة", "window", "هذا {{c1::بيت}} جميل", "house"),
                ("de", deck_de, "der Tisch", "the table", "der Stuhl", "the chair", "das Fenster", "the window", "ja", "die Tür", "the door", "Ich {{c1::lerne::verb}} Deutsch", "to learn"),
                ("ja", deck_ja, "山", "mountain", "川", "river", "海", "sea", "はい", "空", "sky", "これは{{c1::本}}です", "book"),
            ]
            for (
                lang,
                did,
                b_f,
                b_b,
                r_f,
                r_b,
                o1_f,
                o1_b,
                o1_flag,
                o2_f,
                o2_b,
                c_text,
                c_extra,
            ) in loc_specs:
                nt_b = loc_models[lang][1]
                flds_b = [f["name"] for f in nt_b["flds"]]
                nb = col.new_note(nt_b)
                nb[flds_b[0]] = b_f
                nb[flds_b[1]] = b_b
                nb.tags = [f"m1-loc-{lang}", "m1-loc-basic"]
                col.add_note(nb, did)

                nt_r = loc_models[lang][2]
                flds_r = [f["name"] for f in nt_r["flds"]]
                nr = col.new_note(nt_r)
                nr[flds_r[0]] = r_f
                nr[flds_r[1]] = r_b
                nr.tags = [f"m1-loc-{lang}", "m1-loc-reversed"]
                col.add_note(nr, did)

                nt_o = loc_models[lang][3]
                flds_o = [f["name"] for f in nt_o["flds"]]
                no1 = col.new_note(nt_o)
                no1[flds_o[0]] = o1_f
                no1[flds_o[1]] = o1_b
                no1[flds_o[2]] = o1_flag
                no1.tags = [f"m1-loc-{lang}", "m1-loc-opt-rev-on"]
                col.add_note(no1, did)

                no2 = col.new_note(nt_o)
                no2[flds_o[0]] = o2_f
                no2[flds_o[1]] = o2_b
                no2[flds_o[2]] = ""
                no2.tags = [f"m1-loc-{lang}", "m1-loc-opt-rev-off"]
                col.add_note(no2, did)

                nt_c = loc_models[lang][5]
                flds_c = [f["name"] for f in nt_c["flds"]]
                nc = col.new_note(nt_c)
                nc[flds_c[0]] = c_text
                nc[flds_c[1]] = c_extra
                nc.tags = [f"m1-loc-{lang}", "m1-loc-cloze"]
                col.add_note(nc, did)

            # 8. Cloze variants (standard, hint, repeated, grouped, nested, MathJax, HTML/media, c0, unclosed, stray)
            cloze_cases = [
                ("m1-cloze-standard", "{{c1::standard}} deletion example", "standard"),
                ("m1-cloze-hint", "{{c2::ephemeral::adj::short-lived}} vocabulary", "hint"),
                ("m1-cloze-repeated", "{{c1::alpha}} and {{c1::beta}} appear together", "repeated"),
                ("m1-cloze-grouped", "{{c1,2::grouped term}} generates two cards", "grouped"),
                ("m1-cloze-nested", "{{c1::outer {{c2::inner}} text}} nested", "nested"),
                ("m1-cloze-mathjax", r"{{c1::\(x^2 + \frac{1}{2}\)}} and \[x^{\frac{1}{2}}\]", "mathjax"),
                (
                    "m1-cloze-media",
                    '{{c1::<b>bold term</b> <img src="café-絵.png"> [sound:pronunciation-日本語.wav]}}',
                    "html-media",
                ),
                ("m1-cloze-c0", "{{c0::zero-only cloze}}", "c0-only"),
                ("m1-cloze-unclosed", "{{c1::unclosed cloze marker", "unclosed"),
                ("m1-cloze-stray", "stray }} closer without opener", "stray"),
            ]
            for tag, text, extra in cloze_cases:
                nc = col.new_note(nt_cloze)
                nc["Text"] = text
                nc["Back Extra"] = extra
                nc.tags = [tag]
                col.add_note(nc, deck_cloze)

            # Review 2 cards in M1::Core (one Basic+Reversed card + one Basic card)
            rev_cids = col.db.list(
                """
                SELECT c.id FROM cards c
                JOIN notes n ON n.id = c.nid
                WHERE (n.tags LIKE '%m1-reversed%' AND c.ord = 0)
                   OR (n.tags LIKE '%m1-basic-media%' AND c.ord = 0)
                ORDER BY n.tags, c.ord
                """
            )
            assert len(rev_cids) == 2
            col.decks.select(deck_core)
            for cid in rev_cids:
                queued = col.sched.get_queued_cards(fetch_limit=20)
                match = next((qc for qc in queued.cards if qc.card.id == cid), None)
                assert match is not None, f"Expected card {cid} in queued cards"
                card = col.get_card(cid)
                card.start_timer()
                col.sched.answer_card(
                    col.sched.build_answer(card=card, states=match.states, rating=3)
                )

            col.export_anki_package(
                out_path=str(fixtures_dir / "m1-modern.apkg"),
                options=ExportAnkiPackageOptions(
                    with_scheduling=True,
                    with_deck_configs=True,
                    with_media=True,
                    legacy=False,
                ),
                limit=ExportLimit(whole_collection=Empty()),
            )

            col.export_anki_package(
                out_path=str(fixtures_dir / "m1-legacy-v11.apkg"),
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

    with zipfile.ZipFile(fixtures_dir / "m1-legacy-v11.apkg") as source:
        names = sorted(source.namelist())
        write_deterministic_zip(
            fixtures_dir / "m1-legacy-anki21.apkg",
            [(name, source.read(name)) for name in names if name != "meta"],
        )
        write_deterministic_zip(
            fixtures_dir / "m1-legacy-anki2.apkg",
            [
                ("collection.anki2" if name == "collection.anki21" else name, source.read(name))
                for name in names
                if name not in {"meta", "collection.anki2"}
            ],
        )

    # Additional deterministic corrupt archive cases
    cctx = zstd.ZstdCompressor(level=3)
    empty_media_zstd = cctx.compress(b"")
    dummy_zstd = cctx.compress(b"SQLite format 3\x00" + b"\x00" * 64)

    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        with closing(sqlite3.connect(tf.name)) as conn:
            conn.execute("CREATE TABLE col (ver INTEGER)")
            conn.execute("INSERT INTO col VALUES (11)")
            conn.commit()
        dummy_legacy_sqlite = Path(tf.name).read_bytes()

    # 1. corrupt-truncated-zstd.apkg
    write_deterministic_zip(
        fixtures_dir / "corrupt-truncated-zstd.apkg",
        [
            ("meta", b"\x08\x03"),
            ("collection.anki21b", dummy_zstd[:16]),
            ("media", empty_media_zstd),
        ],
    )

    # 2. corrupt-bad-media-map.apkg (.anki21 layout with malformed JSON media index)
    write_deterministic_zip(
        fixtures_dir / "corrupt-bad-media-map.apkg",
        [
            ("meta", b"\x08\x02"),
            ("collection.anki21", dummy_legacy_sqlite),
            ("collection.anki2", b"stub"),
            ("media", b"{not-valid-json"),
        ],
    )

    # 3. corrupt-bad-meta.apkg (unsupported PackageMetadata version = 99)
    write_deterministic_zip(
        fixtures_dir / "corrupt-bad-meta.apkg",
        [
            ("meta", b"\x08\x63"),
            ("collection.anki21b", dummy_zstd),
            ("media", empty_media_zstd),
        ],
    )

    # 4. corrupt-bad-sqlite.apkg (.anki2 layout with non-SQLite database bytes)
    write_deterministic_zip(
        fixtures_dir / "corrupt-bad-sqlite.apkg",
        [
            ("collection.anki2", b"NOT A SQLITE DATABASE HEADER\x00" * 16),
            ("media", b"{}"),
        ],
    )


def generate_scale_fixtures(scale_dir: Path, targets_mib: list[float]) -> dict:
    """Generate deterministic 5/25/50 MiB scale decks using incompressible WAV media chunks."""
    scale_dir.mkdir(parents=True, exist_ok=True)
    anki.lang.set_lang("en")
    results = {}

    for mib in targets_mib:
        if mib == 50:
            # Target ~49.5 MiB so compressed .apkg stays comfortably <= 52,428,800 B (50 MiB limit)
            target_bytes = int(49.5 * 1024 * 1024)
            label = "50mib"
        else:
            target_bytes = int(mib * 1024 * 1024)
            label = f"{int(mib)}mib" if float(mib).is_integer() else f"{mib}mib"

        out_path = scale_dir / f"scale-{label}.apkg"
        with tempfile.TemporaryDirectory(prefix=f"anki-scale-{label}-") as tmp:
            tmp_path = Path(tmp)
            col = Collection(str(tmp_path / "collection.anki2"))
            try:
                col.set_config("fsrs", True)
                deck_a = col.decks.id("Scale::Vocabulary")
                deck_b = col.decks.id("Scale::Cloze")

                nt_basic = col.models.by_name("Basic")
                nt_rev = col.models.by_name("Basic (and reversed card)")
                nt_opt = col.models.by_name("Basic (optional reversed card)")
                nt_cloze = col.models.by_name("Cloze")
                assert nt_basic and nt_rev and nt_opt and nt_cloze

                chunk_size = 2 * 1024 * 1024 if target_bytes >= 20 * 1024 * 1024 else 1 * 1024 * 1024
                approx_base_overhead = 120 * 1024
                media_budget = max(chunk_size, target_bytes - approx_base_overhead)
                num_chunks = max(1, media_budget // chunk_size)
                remainder = media_budget - (num_chunks * chunk_size)

                chunk_names: list[str] = []
                for idx in range(num_chunks):
                    name = f"scale-{label}-chunk-{idx:02d}.wav"
                    data = make_incompressible_wav(chunk_size, f"{label}-chunk-{idx}")
                    col.media.write_data(name, data)
                    chunk_names.append(name)

                if remainder >= 64 * 1024:
                    tail_name = f"scale-{label}-chunk-tail.wav"
                    col.media.write_data(
                        tail_name,
                        make_incompressible_wav(remainder, f"{label}-chunk-tail"),
                    )
                    chunk_names.append(tail_name)

                for i in range(240):
                    media_ref = f"[sound:{chunk_names[i % len(chunk_names)]}]"
                    mod4 = i % 4
                    if mod4 == 0:
                        n = col.new_note(nt_basic)
                        n["Front"] = f"Scale term {i:03d} {media_ref}"
                        n["Back"] = f"Definition {i:03d} <i>example</i>"
                        n.tags = ["scale", f"batch-{i // 50}"]
                        col.add_note(n, deck_a)
                    elif mod4 == 1:
                        n = col.new_note(nt_rev)
                        n["Front"] = f"Reversed term {i:03d}"
                        n["Back"] = f"Reversed gloss {i:03d} {media_ref}"
                        n.tags = ["scale", "reversed"]
                        col.add_note(n, deck_a)
                    elif mod4 == 2:
                        n = col.new_note(nt_opt)
                        n["Front"] = f"Optional term {i:03d}"
                        n["Back"] = f"Optional gloss {i:03d}"
                        n["Add Reverse"] = "yes" if (i % 8 == 2) else ""
                        n.tags = ["scale", "opt-rev"]
                        col.add_note(n, deck_a)
                    else:
                        n = col.new_note(nt_cloze)
                        n["Text"] = f"Sentence {i:03d} with {{{{c1::cloze target {i:03d}::hint}}}} {media_ref}"
                        n["Back Extra"] = f"Extra note {i:03d}"
                        n.tags = ["scale", "cloze"]
                        col.add_note(n, deck_b)

                col.decks.select(deck_a)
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

                actual_size = out_path.stat().st_size
                if actual_size > MAX_ARCHIVE_BYTES or (mib == 50 and actual_size < int(49.0 * 1024 * 1024)):
                    delta = target_bytes - actual_size
                    tail_name = chunk_names[-1]
                    old_tail = col.media.get(tail_name)
                    assert old_tail is not None
                    new_tail_len = max(1024, len(old_tail) + delta)
                    col.media.write_data(
                        tail_name,
                        make_incompressible_wav(new_tail_len, f"{label}-chunk-adjusted"),
                    )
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

        actual_size = out_path.stat().st_size
        assert actual_size <= MAX_ARCHIVE_BYTES, f"{out_path.name} exceeded 50 MiB limit: {actual_size}"
        results[out_path.name] = {
            "target_mib": mib,
            "size_bytes": actual_size,
            "within_max_archive_bytes": actual_size <= MAX_ARCHIVE_BYTES,
            "note_count": 240,
            "media_chunks": len(chunk_names),
        }

    manifest_path = scale_dir / "manifest.json"
    manifest_path.write_text(json.dumps({"scale_fixtures": results}, indent=2, sort_keys=True) + "\n")
    return results


def _zstd_decompress(dctx: zstd.ZstdDecompressor, data: bytes) -> bytes:
    with dctx.stream_reader(io.BytesIO(data)) as reader:
        return reader.read()


def summarize_valid_apkg(apkg_path: Path) -> dict:
    """Build deterministic logical manifest summary for a valid .apkg fixture."""
    with zipfile.ZipFile(apkg_path, "r") as zf:
        member_names = sorted(zf.namelist())
        members = {name: zf.read(name) for name in member_names}

    has_meta = "meta" in members
    meta_version = None
    if has_meta and len(members["meta"]) >= 2 and members["meta"][0] == 0x08:
        meta_version = members["meta"][1]

    dctx = zstd.ZstdDecompressor()
    if "collection.anki21b" in members:
        fmt = "anki21b"
        db_member = "collection.anki21b"
        db_bytes = _zstd_decompress(dctx, members["collection.anki21b"])
        media_proto = MediaEntries()
        media_proto.ParseFromString(_zstd_decompress(dctx, members["media"]))
        media_sha256 = {}
        for idx, entry in enumerate(media_proto.entries):
            raw = _zstd_decompress(dctx, members[str(idx)])
            media_sha256[entry.name] = hashlib.sha256(raw).hexdigest()
    elif "collection.anki21" in members:
        fmt = "anki21"
        db_member = "collection.anki21"
        db_bytes = members["collection.anki21"]
        media_map = json.loads(members["media"].decode("utf-8"))
        media_sha256 = {
            fname: hashlib.sha256(members[idx]).hexdigest()
            for idx, fname in media_map.items()
        }
    else:
        fmt = "anki2"
        db_member = "collection.anki2"
        db_bytes = members["collection.anki2"]
        media_map = json.loads(members["media"].decode("utf-8"))
        media_sha256 = {
            fname: hashlib.sha256(members[idx]).hexdigest()
            for idx, fname in media_map.items()
        }

    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        tf.write(db_bytes)
        tf.flush()
        with closing(sqlite3.connect(tf.name)) as conn:
            conn.create_collation(
                "unicase",
                lambda a, b: (a.lower() > b.lower()) - (a.lower() < b.lower()),
            )
            schema_ver = conn.execute("SELECT ver FROM col").fetchone()[0]
            if schema_ver >= 18:
                decks = {
                    row[0]: row[1].replace("\x1f", "::")
                    for row in conn.execute("SELECT id, name FROM decks").fetchall()
                }
                notetypes = {}
                for row in conn.execute("SELECT id, name, config FROM notetypes").fetchall():
                    ntid, ntname, nt_cfg_bytes = row[0], row[1], row[2]
                    nt_cfg = notetypes_pb2.Notetype.Config()
                    nt_cfg.ParseFromString(nt_cfg_bytes)
                    fields = [
                        r[0]
                        for r in conn.execute(
                            "SELECT name FROM fields WHERE ntid = ? ORDER BY ord",
                            (ntid,),
                        ).fetchall()
                    ]
                    templates = []
                    for tname, tcfg_bytes in conn.execute(
                        "SELECT name, config FROM templates WHERE ntid = ? ORDER BY ord",
                        (ntid,),
                    ).fetchall():
                        tcfg = notetypes_pb2.Notetype.Template.Config()
                        tcfg.ParseFromString(tcfg_bytes)
                        templates.append(
                            {"name": tname, "qfmt": tcfg.q_format, "afmt": tcfg.a_format}
                        )
                    notetypes[ntid] = {
                        "name": ntname,
                        "type": int(nt_cfg.kind),
                        "fields": fields,
                        "templates": templates,
                    }
            else:
                col_row = conn.execute("SELECT decks, models FROM col").fetchone()
                decks = {int(k): v["name"] for k, v in json.loads(col_row[0]).items()}
                notetypes = {
                    int(k): {
                        "name": v["name"],
                        "type": v["type"],
                        "fields": [f["name"] for f in sorted(v["flds"], key=lambda x: x["ord"])],
                        "templates": [
                            {"name": t["name"], "qfmt": t["qfmt"], "afmt": t["afmt"]}
                            for t in sorted(v["tmpls"], key=lambda x: x["ord"])
                        ],
                    }
                    for k, v in json.loads(col_row[1]).items()
                }

            cards_by_nid: dict[int, list[dict]] = {}
            for nid, did, ord_num, ctype, reps in conn.execute(
                "SELECT nid, did, ord, type, reps FROM cards ORDER BY nid, ord"
            ).fetchall():
                cards_by_nid.setdefault(nid, []).append(
                    {
                        "deck": decks.get(did, "Default"),
                        "ord": ord_num,
                        "reviewed": (ctype != 0 or reps > 0),
                    }
                )

            notes_logical = []
            for nid, mid, tags, flds in conn.execute(
                "SELECT id, mid, tags, flds FROM notes"
            ).fetchall():
                nt = notetypes[mid]
                note_cards = cards_by_nid.get(nid, [])
                notes_logical.append(
                    {
                        "notetype": nt["name"],
                        "deck": note_cards[0]["deck"] if note_cards else "Default",
                        "fields": flds.split("\x1f"),
                        "tags": sorted(t for t in tags.strip().split(" ") if t),
                        "card_ords": [c["ord"] for c in note_cards],
                        "reviewed_cards": sum(1 for c in note_cards if c["reviewed"]),
                    }
                )
            notes_logical.sort(
                key=lambda item: (
                    item["deck"],
                    item["notetype"],
                    item["fields"],
                    item["tags"],
                )
            )
            revlog_count = conn.execute("SELECT COUNT(*) FROM revlog").fetchone()[0]
            card_count = conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]

    used_nt_names = sorted({n["notetype"] for n in notes_logical})
    notetypes_logical = sorted(
        [nt for nt in notetypes.values() if nt["name"] in used_nt_names],
        key=lambda item: item["name"],
    )

    return {
        "format": fmt,
        "db_member": db_member,
        "has_meta": has_meta,
        "meta_version": meta_version,
        "schema_version": schema_ver,
        "zip_entries": member_names,
        "deck_names": sorted(decks.values()),
        "notetype_count": len(notetypes_logical),
        "notetypes": notetypes_logical,
        "note_count": len(notes_logical),
        "card_count": card_count,
        "revlog_count": revlog_count,
        "media_sha256": dict(sorted(media_sha256.items())),
        "notes": notes_logical,
    }


CORRUPT_SPECS = {
    "corrupt-not-zip.apkg": {
        "expected_error_code": "NOT_A_ZIP",
        "reason": "Raw non-ZIP bytes",
    },
    "corrupt-missing-col.apkg": {
        "expected_error_code": "CORRUPT_PACKAGE",
        "reason": "ZIP with meta v3 but missing collection.anki21b",
    },
    "corrupt-truncated-zstd.apkg": {
        "expected_error_code": "CORRUPT_PACKAGE",
        "reason": "ZIP with meta v3 and truncated collection.anki21b Zstd frame",
    },
    "corrupt-bad-media-map.apkg": {
        "expected_error_code": "CORRUPT_PACKAGE",
        "reason": "Legacy .anki21 ZIP with malformed JSON media index",
    },
    "corrupt-bad-meta.apkg": {
        "expected_error_code": "UNSUPPORTED_SCHEMA",
        "reason": "ZIP with unsupported PackageMetadata version 99",
    },
    "corrupt-bad-sqlite.apkg": {
        "expected_error_code": "CORRUPT_PACKAGE",
        "reason": "Legacy .anki2 ZIP whose collection.anki2 is non-SQLite bytes",
    },
}


def write_manifest(fixtures_dir: Path) -> Path:
    valid_names = [
        name
        for name in (
            "modern-fsrs.apkg",
            "modern-no-sched.apkg",
            "legacy-v11.apkg",
            "legacy-anki21.apkg",
            "legacy-anki2.apkg",
            "m1-modern.apkg",
            "m1-legacy-v11.apkg",
            "m1-legacy-anki21.apkg",
            "m1-legacy-anki2.apkg",
        )
        if (fixtures_dir / name).is_file()
    ]
    corrupt_names = [
        name for name in sorted(CORRUPT_SPECS) if (fixtures_dir / name).is_file()
    ]

    manifest = {
        "manifest_version": 1,
        "generator": "scripts/generate_fixtures.py",
        "anki_version": "26.9.4",
        "valid_fixtures": {
            name: summarize_valid_apkg(fixtures_dir / name) for name in valid_names
        },
        "corrupt_fixtures": {
            name: {
                **CORRUPT_SPECS[name],
                "size_bytes": (fixtures_dir / name).stat().st_size,
                "sha256": hashlib.sha256((fixtures_dir / name).read_bytes()).hexdigest(),
            }
            for name in corrupt_names
        },
    }
    manifest_path = fixtures_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
    return manifest_path


def parse_args() -> argparse.Namespace:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Generate Anki Toolbox .apkg fixtures.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=root / "fixtures",
        help="Target directory for generated fixtures (default: <repo>/fixtures).",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--poc-only",
        action="store_true",
        help="Generate only the 7 PoC baseline fixtures.",
    )
    mode.add_argument(
        "--m1-only",
        action="store_true",
        help="Generate only the M1 fixtures and manifest.json.",
    )
    mode.add_argument(
        "--scale-only",
        action="store_true",
        help="Generate only the --scale decks without modifying standard fixtures.",
    )
    parser.add_argument(
        "--scale",
        type=str,
        default="",
        help="Comma-separated scale targets in MiB (e.g. 5,25,50) written into <out-dir>/scale/.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    fixtures_dir: Path = args.out_dir.resolve()
    fixtures_dir.mkdir(parents=True, exist_ok=True)

    if not args.scale_only:
        if not args.m1_only:
            generate_poc_fixtures(fixtures_dir)
        if not args.poc_only:
            generate_m1_fixtures(fixtures_dir)
            write_manifest(fixtures_dir)

    if args.scale:
        targets = [float(item.strip()) for item in args.scale.split(",") if item.strip()]
        generate_scale_fixtures(fixtures_dir / "scale", targets)

    print("Generated fixtures:")
    for p in sorted(fixtures_dir.iterdir()):
        if p.is_file():
            print(f"  {p.name}: {p.stat().st_size} bytes")
    scale_dir = fixtures_dir / "scale"
    if scale_dir.is_dir():
        for p in sorted(scale_dir.iterdir()):
            if p.is_file():
                print(f"  scale/{p.name}: {p.stat().st_size} bytes")


if __name__ == "__main__":
    main()
