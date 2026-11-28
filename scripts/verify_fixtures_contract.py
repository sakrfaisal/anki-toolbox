#!/usr/bin/env python3
"""Verify M1 multi-format fixture layout, content, reproducibility, scale, and Anki 26.9.4 import."""

from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path

import zstandard as zstd
from anki.collection import Collection
from anki.import_export_pb2 import (
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
    MediaEntries,
)

MAX_ARCHIVE_BYTES = 50 * 1024 * 1024  # 52,428,800 bytes


def zstd_decompress(dctx: zstd.ZstdDecompressor, data: bytes) -> bytes:
    with dctx.stream_reader(io.BytesIO(data)) as reader:
        return reader.read()


def verify_archive_layout_and_schema(fixtures_dir: Path) -> None:
    dctx = zstd.ZstdDecompressor()

    # 1. m1-modern.apkg (.anki21b, Schema 18)
    with zipfile.ZipFile(fixtures_dir / "m1-modern.apkg", "r") as zf:
        names = set(zf.namelist())
        assert {"meta", "collection.anki21b", "collection.anki2", "media"}.issubset(names)
        assert zf.read("meta") == b"\x08\x03"
        db_bytes = zstd_decompress(dctx, zf.read("collection.anki21b"))
        media_proto = MediaEntries()
        media_proto.ParseFromString(zstd_decompress(dctx, zf.read("media")))
        assert len(media_proto.entries) == 4
        for idx in range(len(media_proto.entries)):
            assert str(idx) in names
            assert len(zstd_decompress(dctx, zf.read(str(idx)))) > 0
    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        tf.write(db_bytes)
        tf.flush()
        with closing(sqlite3.connect(tf.name)) as conn:
            assert conn.execute("SELECT ver FROM col").fetchone()[0] == 18

    # 2. m1-legacy-v11.apkg (.anki21, Schema 11, meta v2 + collection.anki2 stub)
    with zipfile.ZipFile(fixtures_dir / "m1-legacy-v11.apkg", "r") as zf:
        names = set(zf.namelist())
        assert {"meta", "collection.anki21", "collection.anki2", "media"}.issubset(names)
        assert zf.read("meta") == b"\x08\x02"
        media_map = json.loads(zf.read("media").decode("utf-8"))
        assert len(media_map) == 4
        for idx in media_map:
            assert idx in names
        db_bytes = zf.read("collection.anki21")
    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        tf.write(db_bytes)
        tf.flush()
        with closing(sqlite3.connect(tf.name)) as conn:
            assert conn.execute("SELECT ver FROM col").fetchone()[0] == 11

    # 3. m1-legacy-anki21.apkg (.anki21, Schema 11, without meta)
    with zipfile.ZipFile(fixtures_dir / "m1-legacy-anki21.apkg", "r") as zf:
        names = set(zf.namelist())
        assert "meta" not in names
        assert {"collection.anki21", "media"}.issubset(names)
        media_map = json.loads(zf.read("media").decode("utf-8"))
        assert len(media_map) == 4
        db_bytes = zf.read("collection.anki21")
    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        tf.write(db_bytes)
        tf.flush()
        with closing(sqlite3.connect(tf.name)) as conn:
            assert conn.execute("SELECT ver FROM col").fetchone()[0] == 11

    # 4. m1-legacy-anki2.apkg (.anki2, Schema 11, without meta or collection.anki21)
    with zipfile.ZipFile(fixtures_dir / "m1-legacy-anki2.apkg", "r") as zf:
        names = set(zf.namelist())
        assert "meta" not in names and "collection.anki21" not in names
        assert {"collection.anki2", "media"}.issubset(names)
        media_map = json.loads(zf.read("media").decode("utf-8"))
        assert len(media_map) == 4
        db_bytes = zf.read("collection.anki2")
    with tempfile.NamedTemporaryFile(suffix=".sqlite") as tf:
        tf.write(db_bytes)
        tf.flush()
        with closing(sqlite3.connect(tf.name)) as conn:
            assert conn.execute("SELECT ver FROM col").fetchone()[0] == 11

    print("Archive layouts & SQLite schemas (11 vs 18) verified across all 4 M1 formats")


def verify_manifest_content(fixtures_dir: Path) -> None:
    manifest = json.loads((fixtures_dir / "manifest.json").read_text())
    expected_valid = {
        "modern-fsrs.apkg",
        "modern-no-sched.apkg",
        "legacy-v11.apkg",
        "legacy-anki21.apkg",
        "legacy-anki2.apkg",
        "m1-modern.apkg",
        "m1-legacy-v11.apkg",
        "m1-legacy-anki21.apkg",
        "m1-legacy-anki2.apkg",
    }
    assert expected_valid.issubset(set(manifest["valid_fixtures"].keys()))
    expected_corrupt = {
        "corrupt-not-zip.apkg": "NOT_A_ZIP",
        "corrupt-missing-col.apkg": "CORRUPT_PACKAGE",
        "corrupt-truncated-zstd.apkg": "CORRUPT_PACKAGE",
        "corrupt-bad-media-map.apkg": "CORRUPT_PACKAGE",
        "corrupt-bad-meta.apkg": "UNSUPPORTED_SCHEMA",
        "corrupt-bad-sqlite.apkg": "CORRUPT_PACKAGE",
    }
    for cname, ecode in expected_corrupt.items():
        assert manifest["corrupt_fixtures"][cname]["expected_error_code"] == ecode

    ref = manifest["valid_fixtures"]["m1-modern.apkg"]
    assert ref["note_count"] == 31
    assert ref["card_count"] == 41
    assert ref["revlog_count"] == 2
    assert set(ref["media_sha256"].keys()) == {
        "café-絵.png",
        "front-diagram.png",
        "pronunciation-日本語.wav",
        "back-audio.wav",
    }

    # Check parity across all 4 M1 formats
    for name in ("m1-legacy-v11.apkg", "m1-legacy-anki21.apkg", "m1-legacy-anki2.apkg"):
        other = manifest["valid_fixtures"][name]
        for key in ("notes", "notetypes", "media_sha256", "revlog_count", "card_count", "note_count", "deck_names"):
            assert ref[key] == other[key], f"Logical parity mismatch in {name}.{key}"

    # Verify localized notetypes exist
    nt_names = {nt["name"] for nt in ref["notetypes"]}
    for required_nt in (
        "Basic",
        "Basic (and reversed card)",
        "Basic (optional reversed card)",
        "Basic (type in the answer)",
        "Cloze",
        "أساسي",
        "أساسي (وبطاقة معكوسة)",
        "أساسي (وبطاقة معكوسة اختيارية)",
        "ملء فراغات",
        "Einfach",
        "Einfach (und die umgekehrte Richtung)",
        "Einfach (und wahlweise die umgekehrte Richtung)",
        "Lückentext",
        "基本",
        "基本 (表面と裏面を反転したカードも作成)",
        "基本 (任意で反転カードを作成)",
        "穴埋め問題",
    ):
        assert required_nt in nt_names, f"Missing notetype {required_nt}"

    # Verify tag-indexed notes and card counts
    by_tag = {}
    for note in ref["notes"]:
        for t in note["tags"]:
            by_tag.setdefault(t, []).append(note)

    assert by_tag["m1-reversed"][0]["card_ords"] == [0, 1]
    assert by_tag["m1-reversed"][0]["reviewed_cards"] >= 1
    assert by_tag["m1-opt-rev-on"][0]["card_ords"] == [0, 1]
    assert by_tag["m1-opt-rev-off"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-standard"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-hint"][0]["card_ords"] == [1]
    assert by_tag["m1-cloze-repeated"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-grouped"][0]["card_ords"] == [0, 1]
    assert by_tag["m1-cloze-nested"][0]["card_ords"] == [0, 1]
    assert by_tag["m1-cloze-mathjax"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-media"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-c0"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-unclosed"][0]["card_ords"] == [0]
    assert by_tag["m1-cloze-stray"][0]["card_ords"] == [0]

    missing_note = by_tag["m1-missing-media"][0]
    assert "missing.png" in missing_note["fields"][0]
    assert "missing.mp3" in missing_note["fields"][1]
    assert "missing.png" not in ref["media_sha256"]
    assert "missing.mp3" not in ref["media_sha256"]

    print("Manifest content, localized templates, Cloze variants, and missing media verified")


def verify_reproducibility(root: Path, fixtures_dir: Path) -> None:
    gen_script = root / "scripts" / "generate_fixtures.py"
    with tempfile.TemporaryDirectory(prefix="anki-repro-1-") as d1, tempfile.TemporaryDirectory(prefix="anki-repro-2-") as d2:
        for out in (d1, d2):
            subprocess.run(
                [sys.executable, str(gen_script), "--out-dir", out],
                check=True,
                stdout=subprocess.DEVNULL,
            )
        m1 = (Path(d1) / "manifest.json").read_bytes()
        m2 = (Path(d2) / "manifest.json").read_bytes()
        m_main = (fixtures_dir / "manifest.json").read_bytes()
        assert m1 == m2 == m_main, "manifest.json must be byte-identical across independent runs"
    print("Deterministic reproducibility verified across 2 independent runs (identical manifest.json)")


def verify_anki_clean_reimports(fixtures_dir: Path) -> None:
    opts = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)
    for name in ("m1-modern.apkg", "m1-legacy-v11.apkg", "m1-legacy-anki21.apkg", "m1-legacy-anki2.apkg"):
        with tempfile.TemporaryDirectory(prefix=f"anki-reimport-{name}-") as td:
            profile_dir = Path(td)
            with closing(Collection(str(profile_dir / "collection.anki2"))) as col:
                col.import_anki_package(
                    ImportAnkiPackageRequest(
                        package_path=str(fixtures_dir / name),
                        options=opts,
                    )
                )
                note_count = col.db.scalar("SELECT COUNT(*) FROM notes")
                card_count = col.db.scalar("SELECT COUNT(*) FROM cards")
                revlog_count = col.db.scalar("SELECT COUNT(*) FROM revlog")
                media_files = sorted(
                    p.name for p in Path(col.media.dir()).iterdir() if p.is_file()
                )
                assert note_count == 31, f"{name}: expected 31 notes, got {note_count}"
                assert card_count == 41, f"{name}: expected 41 cards, got {card_count}"
                assert revlog_count == 2, f"{name}: expected 2 revlog, got {revlog_count}"
                assert media_files == [
                    "back-audio.wav",
                    "café-絵.png",
                    "front-diagram.png",
                    "pronunciation-日本語.wav",
                ], f"{name}: unexpected media {media_files}"
    print("Official Anki 26.9.4 clean re-import verified for all 4 M1 formats")


def verify_scale_fixtures(root: Path, fixtures_dir: Path) -> None:
    scale_dir = fixtures_dir / "scale"
    needed = ("scale-5mib.apkg", "scale-25mib.apkg", "scale-50mib.apkg")
    if not all((scale_dir / name).is_file() for name in needed):
        subprocess.run(
            [
                sys.executable,
                str(root / "scripts" / "generate_fixtures.py"),
                "--out-dir",
                str(fixtures_dir),
                "--scale-only",
                "--scale",
                "5,25,50",
            ],
            check=True,
        )

    s5 = (scale_dir / "scale-5mib.apkg").stat().st_size
    s25 = (scale_dir / "scale-25mib.apkg").stat().st_size
    s50 = (scale_dir / "scale-50mib.apkg").stat().st_size

    assert 4.5 * 1024 * 1024 <= s5 <= 5.5 * 1024 * 1024, f"5mib out of range: {s5}"
    assert 24.0 * 1024 * 1024 <= s25 <= 26.0 * 1024 * 1024, f"25mib out of range: {s25}"
    assert 49.0 * 1024 * 1024 <= s50 <= MAX_ARCHIVE_BYTES, f"50mib out of range: {s50}"

    # Verify scale-5mib cleanly imports in Anki 26.9.4
    with tempfile.TemporaryDirectory(prefix="anki-scale-import-") as td:
        with closing(Collection(str(Path(td) / "collection.anki2"))) as col:
            col.import_anki_package(
                ImportAnkiPackageRequest(
                    package_path=str(scale_dir / "scale-5mib.apkg"),
                    options=ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True),
                )
            )
            assert col.db.scalar("SELECT COUNT(*) FROM notes") == 240
            assert col.db.scalar("SELECT COUNT(*) FROM revlog") == 1

    print(
        f"Scale fixtures verified: 5mib={s5:,} B, 25mib={s25:,} B, 50mib={s50:,} B (<= {MAX_ARCHIVE_BYTES:,} B)"
    )


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    fixtures_dir = root / "fixtures"
    verify_archive_layout_and_schema(fixtures_dir)
    verify_manifest_content(fixtures_dir)
    verify_reproducibility(root, fixtures_dir)
    verify_anki_clean_reimports(fixtures_dir)
    verify_scale_fixtures(root, fixtures_dir)
    print("ALL M1 FIXTURE CONTRACT CHECKS PASSED")


if __name__ == "__main__":
    main()
