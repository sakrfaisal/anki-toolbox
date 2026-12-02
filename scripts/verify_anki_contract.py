#!/usr/bin/env python3
"""Verify APKG contract & 3-profile official Anki 26.9.4 import behavior across all formats."""

from __future__ import annotations

import argparse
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
    IMPORT_ANKI_PACKAGE_UPDATE_CONDITION_IF_NEWER,
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
    MediaEntries,
)

SCHEMA_18_TABLES = {
    "col": "id",
    "notes": "id",
    "cards": "id",
    "revlog": "id",
    "graves": "oid, type",
    "deck_config": "id",
    "config": "KEY",
    "tags": "tag",
    "notetypes": "id",
    "fields": "ntid, ord",
    "templates": "ntid, ord",
    "decks": "id",
}

SCHEMA_11_TABLES = {
    "col": "id",
    "notes": "id",
    "cards": "id",
    "revlog": "id",
    "graves": "oid, type",
}


def zstd_decompress(dctx: zstd.ZstdDecompressor, data: bytes) -> bytes:
    with dctx.stream_reader(io.BytesIO(data)) as reader:
        return reader.read()


def read_apkg_raw(apkg_path: Path, fmt: str, work_dir: Path) -> dict:
    with zipfile.ZipFile(apkg_path, "r") as zf:
        members = {info.filename: zf.read(info.filename) for info in zf.infolist()}

    dctx = zstd.ZstdDecompressor()
    if fmt == "anki21b":
        db_bytes = zstd_decompress(dctx, members["collection.anki21b"])
        table_map = SCHEMA_18_TABLES
    elif fmt == "anki21":
        db_bytes = members["collection.anki21"]
        table_map = SCHEMA_11_TABLES
    else:
        db_bytes = members["collection.anki2"]
        table_map = SCHEMA_11_TABLES

    db_path = work_dir / f"{apkg_path.stem}-{fmt}.sqlite"
    db_path.write_bytes(db_bytes)

    conn = sqlite3.connect(str(db_path))
    conn.create_collation(
        "unicase",
        lambda a, b: (a.lower() > b.lower()) - (a.lower() < b.lower()),
    )
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchall()
        assert integrity == [("ok",)], f"{apkg_path.name}: integrity_check failed: {integrity}"

        tables = {}
        for tbl, order_col in table_map.items():
            tables[tbl] = conn.execute(
                f"SELECT * FROM {tbl} ORDER BY {order_col}"
            ).fetchall()
        schema = conn.execute("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").fetchall()
    finally:
        conn.close()

    media = {}
    if fmt == "anki21b":
        media_proto = MediaEntries()
        media_proto.ParseFromString(zstd_decompress(dctx, members["media"]))
        for idx, entry in enumerate(media_proto.entries):
            raw = zstd_decompress(dctx, members[str(idx)])
            media[entry.name] = hashlib.sha256(raw).hexdigest()
    else:
        media_map = json.loads(members["media"].decode("utf-8")) if members.get("media") else {}
        for key, name in media_map.items():
            media[name] = hashlib.sha256(members[key]).hexdigest()

    return {
        "tables": tables,
        "schema": schema,
        "media": media,
        "members": set(members.keys()),
        "stub": members.get("collection.anki2") if fmt == "anki21b" else None,
    }


def snapshot_anki_profile(col: Collection) -> dict:
    notes = {
        row[0]: {"guid": row[1], "flds": row[6], "tags": row[5]}
        for row in col.db.all(
            "SELECT id, guid, mid, mod, usn, tags, flds FROM notes ORDER BY id"
        )
    }
    cards = []
    for cid in col.db.list("SELECT id FROM cards ORDER BY id"):
        c = col.get_card(cid)
        cards.append({
            "id": c.id,
            "nid": c.nid,
            "ord": c.ord,
            "type": c.type,
            "queue": c.queue,
            "due": c.due,
            "ivl": c.ivl,
            "factor": c.factor,
            "reps": c.reps,
            "lapses": c.lapses,
            "memory_state": str(c.memory_state),
        })
    revlog = col.db.all(
        "SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM revlog ORDER BY id"
    )
    media_dir = Path(col.media.dir())
    media = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(media_dir.iterdir())
        if p.is_file()
    }
    return {"notes": notes, "cards": cards, "revlog": revlog, "media": media}


def verify_m1_format_entry(entry: dict, work_dir: Path) -> None:
    fixture_name = entry["fixtureName"]
    fmt = entry["format"]
    orig_apkg = Path(entry["origPath"])
    edited_apkg = Path(entry["editedPath"])
    noop_apkg = Path(entry["noopPath"])
    edited_ids = set(entry["editedNoteIds"])

    case_dir = work_dir / f"m1-{orig_apkg.stem}"
    case_dir.mkdir(parents=True, exist_ok=True)

    for sub in ("orig-raw", "noop-raw", "edit-raw"):
        (case_dir / sub).mkdir(exist_ok=True)
    orig_raw = read_apkg_raw(orig_apkg, fmt, case_dir / "orig-raw")
    noop_raw = read_apkg_raw(noop_apkg, fmt, case_dir / "noop-raw")
    edit_raw = read_apkg_raw(edited_apkg, fmt, case_dir / "edit-raw")

    assert orig_raw["media"] == noop_raw["media"] == edit_raw["media"], (
        f"{fixture_name}: media digests/names diverged"
    )
    assert orig_raw["schema"] == noop_raw["schema"] == edit_raw["schema"], (
        f"{fixture_name}: SQLite schema DDL diverged"
    )
    if fmt == "anki21b":
        assert orig_raw["stub"] is not None and orig_raw["stub"] == edit_raw["stub"], (
            f"{fixture_name}: collection.anki2 stub missing or altered"
        )
        unicase_count = sum(
            1 for _, _, sql in edit_raw["schema"] if sql and "collate unicase" in sql.lower()
        )
        assert unicase_count == 6, f"{fixture_name}: expected 6 COLLATE unicase objects, got {unicase_count}"

    for tbl in orig_raw["tables"]:
        assert orig_raw["tables"][tbl] == noop_raw["tables"][tbl], (
            f"{fixture_name}: no-op changed table {tbl}"
        )
        if tbl != "notes":
            assert orig_raw["tables"][tbl] == edit_raw["tables"][tbl], (
                f"{fixture_name}: edit changed table {tbl}"
            )

    orig_notes = {row[0]: row for row in orig_raw["tables"]["notes"]}
    edit_notes = {row[0]: row for row in edit_raw["tables"]["notes"]}
    assert set(orig_notes.keys()) == set(edit_notes.keys())
    changed_ids = {nid for nid in orig_notes if orig_notes[nid] != edit_notes[nid]}
    assert changed_ids == edited_ids, (
        f"{fixture_name}: expected changed notes {sorted(edited_ids)}, got {sorted(changed_ids)}"
    )
    for nid in changed_ids:
        old, new = orig_notes[nid], edit_notes[nid]
        assert old[:3] == new[:3] and old[5] == new[5] and old[9:] == new[9:]
        assert new[3] > old[3] and new[4] == -1

    # 3-Profile Official Anki 26.9.4 Import Check
    opts_clean = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)
    p1_dir = case_dir / "p1"
    p2_dir = case_dir / "p2"
    p3_dir = case_dir / "p3"
    p1_dir.mkdir()
    p2_dir.mkdir()
    p3_dir.mkdir()

    with (
        closing(Collection(str(p1_dir / "collection.anki2"))) as c1,
        closing(Collection(str(p2_dir / "collection.anki2"))) as c2,
    ):
        c1.import_anki_package(ImportAnkiPackageRequest(package_path=str(orig_apkg), options=opts_clean))
        c2.import_anki_package(ImportAnkiPackageRequest(package_path=str(edited_apkg), options=opts_clean))

        s1 = snapshot_anki_profile(c1)
        s2 = snapshot_anki_profile(c2)
        assert s1["cards"] == s2["cards"], f"{fixture_name}: cards/scheduling diverged"
        assert s1["revlog"] == s2["revlog"], f"{fixture_name}: revlog diverged"
        assert s1["media"] == s2["media"], f"{fixture_name}: media diverged"
        changed_profile_ids = {nid for nid in s1["notes"] if s1["notes"][nid] != s2["notes"][nid]}
        assert changed_profile_ids == edited_ids, (
            f"{fixture_name}: profile changed notes {sorted(changed_profile_ids)} != {sorted(edited_ids)}"
        )

    with closing(Collection(str(p3_dir / "collection.anki2"))) as c3:
        c3.import_anki_package(ImportAnkiPackageRequest(package_path=str(orig_apkg), options=opts_clean))
        before_cards = len(c3.db.list("SELECT id FROM cards"))
        before_revlog = len(c3.db.list("SELECT id FROM revlog"))

        first_did = c3.db.scalar("SELECT did FROM cards WHERE queue >= 0 ORDER BY id LIMIT 1")
        assert first_did is not None, f"{fixture_name}: no active cards in Profile 3"
        c3.decks.select(first_did)
        queued = c3.sched.get_queued_cards(fetch_limit=10)
        assert len(queued.cards) > 0, f"{fixture_name}: expected queued card in Profile 3"
        local_card = c3.get_card(queued.cards[0].card.id)
        local_card.start_timer()
        c3.sched.answer_card(
            c3.sched.build_answer(card=local_card, states=queued.cards[0].states, rating=3)
        )
        mid_revlog = len(c3.db.list("SELECT id FROM revlog"))
        assert mid_revlog == before_revlog + 1

        c3.import_anki_package(
            ImportAnkiPackageRequest(
                package_path=str(edited_apkg),
                options=ImportAnkiPackageOptions(
                    update_notes=IMPORT_ANKI_PACKAGE_UPDATE_CONDITION_IF_NEWER,
                    with_scheduling=False,
                    with_deck_configs=False,
                ),
            )
        )
        assert len(c3.db.list("SELECT id FROM cards")) == before_cards, (
            f"{fixture_name}: Profile 3 re-import created duplicate cards"
        )
        assert len(c3.db.list("SELECT id FROM revlog")) == mid_revlog, (
            f"{fixture_name}: Profile 3 re-import lost newer local review"
        )
        all_flds = c3.db.list("SELECT flds FROM notes")
        assert any(entry["expectedBasicFront"] in f for f in all_flds), (
            f"{fixture_name}: Profile 3 did not update Basic Front"
        )
        assert any(entry["expectedClozeStdText"] in f for f in all_flds), (
            f"{fixture_name}: Profile 3 did not update Cloze Text"
        )

    print(f"{fixture_name} ({fmt}): SQLite integrity, media SHA-256, and 3-profile Anki 26.9.4 import passed")


def verify_poc_entries(manifest: dict, work_dir: Path) -> None:
    poc = manifest["poc"]
    opts = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)

    # Legacy PoC
    for item in poc["legacy"]:
        name = item["name"]
        orig = Path(item["origPath"])
        edited = Path(item["editedPath"])
        fmt = "anki2" if name == "legacy-anki2.apkg" else "anki21"
        case_dir = work_dir / f"poc-{orig.stem}"
        (case_dir / "orig").mkdir(parents=True)
        (case_dir / "edit").mkdir(parents=True)
        before = read_apkg_raw(orig, fmt, case_dir / "orig")
        after = read_apkg_raw(edited, fmt, case_dir / "edit")
        for tbl in before["tables"]:
            if tbl != "notes":
                assert before["tables"][tbl] == after["tables"][tbl], f"{name}: changed {tbl}"
        assert before["media"] == after["media"]

    # Modern FSRS PoC
    m_fsrs = poc["modernFsrs"]
    fsrs_dir = work_dir / "poc-modern-fsrs"
    (fsrs_dir / "o").mkdir(parents=True)
    (fsrs_dir / "n").mkdir(parents=True)
    (fsrs_dir / "e").mkdir(parents=True)
    orig_raw = read_apkg_raw(Path(m_fsrs["origPath"]), "anki21b", fsrs_dir / "o")
    noop_raw = read_apkg_raw(Path(m_fsrs["noopPath"]), "anki21b", fsrs_dir / "n")
    edit_raw = read_apkg_raw(Path(m_fsrs["editedPath"]), "anki21b", fsrs_dir / "e")
    assert orig_raw["media"] == noop_raw["media"] == edit_raw["media"]
    for tbl in SCHEMA_18_TABLES:
        assert orig_raw["tables"][tbl] == noop_raw["tables"][tbl]
        if tbl != "notes":
            assert orig_raw["tables"][tbl] == edit_raw["tables"][tbl]

    p1 = fsrs_dir / "p1"
    p2 = fsrs_dir / "p2"
    p1.mkdir()
    p2.mkdir()
    with (
        closing(Collection(str(p1 / "collection.anki2"))) as c1,
        closing(Collection(str(p2 / "collection.anki2"))) as c2,
    ):
        c1.import_anki_package(ImportAnkiPackageRequest(package_path=m_fsrs["origPath"], options=opts))
        c2.import_anki_package(ImportAnkiPackageRequest(package_path=m_fsrs["editedPath"], options=opts))
        s1 = snapshot_anki_profile(c1)
        s2 = snapshot_anki_profile(c2)
        assert s1["cards"] == s2["cards"]
        assert s1["revlog"] == s2["revlog"]
        assert s1["media"] == s2["media"]


def verify_phase3_entries(manifest: dict, work_dir: Path) -> None:
    phase3 = manifest.get("phase3", {})
    opts = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)

    for entry in phase3.get("tagEdits", []):
        fixture_name = entry["fixtureName"]
        fmt = entry["format"]
        orig_apkg = Path(entry["origPath"])
        edited_apkg = Path(entry["editedPath"])
        edited_nid = entry["editedNoteId"]
        added_tag = entry["addedTag"]

        case_dir = work_dir / f"phase3-tags-{orig_apkg.stem}"
        (case_dir / "orig").mkdir(parents=True, exist_ok=True)
        (case_dir / "edit").mkdir(parents=True, exist_ok=True)
        orig_raw = read_apkg_raw(orig_apkg, fmt, case_dir / "orig")
        edit_raw = read_apkg_raw(edited_apkg, fmt, case_dir / "edit")

        assert orig_raw["media"] == edit_raw["media"], f"{fixture_name}: tag edit altered media"
        assert orig_raw["schema"] == edit_raw["schema"], f"{fixture_name}: tag edit altered schema"
        for tbl in orig_raw["tables"]:
            if tbl != "notes":
                assert orig_raw["tables"][tbl] == edit_raw["tables"][tbl], (
                    f"{fixture_name}: tag edit altered {tbl}"
                )
        orig_notes = {row[0]: row for row in orig_raw["tables"]["notes"]}
        edit_notes = {row[0]: row for row in edit_raw["tables"]["notes"]}
        changed_ids = {nid for nid in orig_notes if orig_notes[nid] != edit_notes[nid]}
        assert changed_ids == {edited_nid}, f"{fixture_name}: tag edit changed {changed_ids}"
        assert added_tag in str(edit_notes[edited_nid][5]).split(), (
            f"{fixture_name}: added tag {added_tag} missing in SQLite notes.tags"
        )

        p1 = case_dir / "p1"
        p2 = case_dir / "p2"
        p1.mkdir()
        p2.mkdir()
        with (
            closing(Collection(str(p1 / "collection.anki2"))) as c1,
            closing(Collection(str(p2 / "collection.anki2"))) as c2,
        ):
            c1.import_anki_package(ImportAnkiPackageRequest(package_path=str(orig_apkg), options=opts))
            c2.import_anki_package(ImportAnkiPackageRequest(package_path=str(edited_apkg), options=opts))
            s1 = snapshot_anki_profile(c1)
            s2 = snapshot_anki_profile(c2)
            assert s1["cards"] == s2["cards"], f"{fixture_name}: tag edit changed cards"
            assert s1["revlog"] == s2["revlog"], f"{fixture_name}: tag edit changed revlog"
            assert s1["media"] == s2["media"], f"{fixture_name}: tag edit changed media"
            assert added_tag in s2["notes"][edited_nid]["tags"].split(), (
                f"{fixture_name}: tag {added_tag} missing after Anki import"
            )

    for entry in phase3.get("prunedMedia", []):
        fixture_name = entry["fixtureName"]
        fmt = entry["format"]
        bloated_apkg = Path(entry["bloatedPath"])
        pruned_apkg = Path(entry["prunedPath"])
        removed = entry["removedName"]

        case_dir = work_dir / f"phase3-prune-{pruned_apkg.stem}"
        (case_dir / "bloated").mkdir(parents=True, exist_ok=True)
        (case_dir / "pruned").mkdir(parents=True, exist_ok=True)
        bloated_raw = read_apkg_raw(bloated_apkg, fmt, case_dir / "bloated")
        pruned_raw = read_apkg_raw(pruned_apkg, fmt, case_dir / "pruned")

        assert bloated_raw["tables"] == pruned_raw["tables"], f"{fixture_name}: prune altered tables"
        assert bloated_raw["schema"] == pruned_raw["schema"], f"{fixture_name}: prune altered schema"
        assert removed in bloated_raw["media"], f"{fixture_name}: bloated missing {removed}"
        assert removed not in pruned_raw["media"], f"{fixture_name}: pruned still contains {removed}"
        expected_media = {k: v for k, v in bloated_raw["media"].items() if k != removed}
        assert pruned_raw["media"] == expected_media, f"{fixture_name}: surviving media digests diverged"

        p1 = case_dir / "p1"
        p1.mkdir()
        with closing(Collection(str(p1 / "collection.anki2"))) as col:
            col.import_anki_package(ImportAnkiPackageRequest(package_path=str(pruned_apkg), options=opts))
            snap = snapshot_anki_profile(col)
            assert removed not in snap["media"], f"{fixture_name}: Anki imported pruned file {removed}"
            assert snap["media"] == expected_media, f"{fixture_name}: imported media mismatch"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gate-dir", type=Path, default=None)
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent

    if args.gate_dir is not None:
        manifest = json.loads((args.gate_dir / "gate-manifest.json").read_text())
        with tempfile.TemporaryDirectory(prefix="anki-verify-") as tmp:
            tmp_path = Path(tmp)
            verify_poc_entries(manifest, tmp_path)
            for entry in manifest["m1Formats"]:
                verify_m1_format_entry(entry, tmp_path)
            verify_phase3_entries(manifest, tmp_path)
    else:
        with tempfile.TemporaryDirectory(prefix="anki-standalone-") as gate_tmp:
            gate_path = Path(gate_tmp)
            subprocess.run(
                [
                    "node",
                    str(root / "scripts" / "verify_compatibility_gate.mjs"),
                    "--prepare-only",
                    str(gate_path),
                ],
                check=True,
                cwd=str(root),
            )
            manifest = json.loads((gate_path / "gate-manifest.json").read_text())
            with tempfile.TemporaryDirectory(prefix="anki-verify-") as tmp:
                tmp_path = Path(tmp)
                verify_poc_entries(manifest, tmp_path)
                for entry in manifest["m1Formats"]:
                    verify_m1_format_entry(entry, tmp_path)
                verify_phase3_entries(manifest, tmp_path)

    print("ALL CONTRACT & 3-PROFILE ANKI 26.9.4 IMPORT CHECKS PASSED")


if __name__ == "__main__":
    main()
