#!/usr/bin/env python3
"""Verify APKG contract & 3-profile official Anki 26.9.4 import behavior."""

from __future__ import annotations

import hashlib
import io
import sqlite3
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

TABLE_ORDER_BY = {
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


def zstd_decompress(dctx: zstd.ZstdDecompressor, data: bytes) -> bytes:
    with dctx.stream_reader(io.BytesIO(data)) as reader:
        return reader.read()


def read_apkg_raw(apkg_path: Path, work_dir: Path) -> dict:
    with zipfile.ZipFile(apkg_path, "r") as zf:
        members = {info.filename: zf.read(info.filename) for info in zf.infolist()}

    dctx = zstd.ZstdDecompressor()
    db_bytes = zstd_decompress(dctx, members["collection.anki21b"])
    db_path = work_dir / f"{apkg_path.stem}.sqlite"
    db_path.write_bytes(db_bytes)

    conn = sqlite3.connect(str(db_path))
    conn.create_collation(
        "unicase",
        lambda a, b: (a.lower() > b.lower()) - (a.lower() < b.lower()),
    )
    try:
        tables = {}
        for tbl, order_col in TABLE_ORDER_BY.items():
            tables[tbl] = conn.execute(
                f"SELECT * FROM {tbl} ORDER BY {order_col}"
            ).fetchall()
    finally:
        conn.close()

    media = {}
    media_proto = MediaEntries()
    media_proto.ParseFromString(zstd_decompress(dctx, members["media"]))
    for idx, entry in enumerate(media_proto.entries):
        raw = zstd_decompress(dctx, members[str(idx)])
        media[entry.name] = hashlib.sha256(raw).hexdigest()

    return {"tables": tables, "media": media}


def verify_legacy_contracts(root: Path, work_dir: Path) -> None:
    fixtures = (
        ("legacy-v11.apkg", "collection.anki21"),
        ("legacy-anki21.apkg", "collection.anki21"),
        ("legacy-anki2.apkg", "collection.anki2"),
    )
    options = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)
    for name, db_member in fixtures:
        original = root / "fixtures" / name
        edited = root / ".tmp-test" / f"edited-{name}"
        case = work_dir / original.stem
        case.mkdir()
        stored = []
        for package in (original, edited):
            with zipfile.ZipFile(package) as archive:
                database_path = case / f"{package.stem}.sqlite"
                database_path.write_bytes(archive.read(db_member))
            with closing(sqlite3.connect(database_path)) as database:
                tables = ("col", "notes", "cards", "revlog", "graves")
                rows = {
                    table: database.execute(
                        f"SELECT * FROM {table} ORDER BY {TABLE_ORDER_BY[table]}"
                    ).fetchall()
                    for table in tables
                }
                rows["schema"] = database.execute("SELECT * FROM sqlite_master ORDER BY name").fetchall()
                stored.append(rows)

        before, after = stored
        for table in before:
            if table != "notes":
                assert before[table] == after[table], f"{name} changed {table}"
        changes = [(a, b) for a, b in zip(before["notes"], after["notes"], strict=True) if a != b]
        assert len(changes) == 1, name
        old, new = changes[0]
        assert old[:3] == new[:3] and old[5] == new[5] and old[7:] == new[7:], name
        assert new[3] > old[3] and new[4] == -1, name
        assert new[6] == old[6].replace("to drink", "to sip", 1), name

        original_profile = case / "original"
        edited_profile = case / "edited"
        original_profile.mkdir()
        edited_profile.mkdir()
        with (
            closing(Collection(str(original_profile / "collection.anki2"))) as initial,
            closing(Collection(str(edited_profile / "collection.anki2"))) as modified,
        ):
            for profile, package in ((initial, original), (modified, edited)):
                profile.import_anki_package(
                    ImportAnkiPackageRequest(package_path=str(package), options=options)
                )
            first = snapshot_anki_profile(initial)
            second = snapshot_anki_profile(modified)
            assert {**first, "notes": second["notes"]} == second, name
            assert len(second["cards"]) == 4 and len(second["revlog"]) == 2, name
            assert len(second["media"]) == 2, name
            assert second["notes"][new[0]]["flds"] == new[6], name

            initial.import_anki_package(
                ImportAnkiPackageRequest(package_path=str(edited), options=options)
            )
            assert snapshot_anki_profile(initial) == second, f"{name} re-import diverged"
        print(f"{name}: layout, SQLite records, media, Anki import and re-import passed")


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


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    orig_apkg = root / "fixtures" / "modern-fsrs.apkg"
    noop_apkg = root / ".tmp-test" / "noop-fsrs.apkg"
    edit_apkg = root / ".tmp-test" / "edited-fsrs.apkg"

    with tempfile.TemporaryDirectory(prefix="anki-verify-") as tmp:
        tmp_path = Path(tmp)
        verify_legacy_contracts(root, tmp_path)
        r1_dir = tmp_path / "r1"
        r2_dir = tmp_path / "r2"
        r3_dir = tmp_path / "r3"
        r1_dir.mkdir()
        r2_dir.mkdir()
        r3_dir.mkdir()

        # 1. Independent package-level SQLite/Zstd/Media contract checks
        orig_raw = read_apkg_raw(orig_apkg, r1_dir)
        noop_raw = read_apkg_raw(noop_apkg, r2_dir)
        edit_raw = read_apkg_raw(edit_apkg, r3_dir)

        assert orig_raw["media"] == noop_raw["media"] == edit_raw["media"], (
            "Media digests/filenames must be identical"
        )
        for tbl in TABLE_ORDER_BY:
            if tbl == "notes":
                continue
            assert orig_raw["tables"][tbl] == noop_raw["tables"][tbl], (
                f"No-op changed table {tbl}"
            )
            assert orig_raw["tables"][tbl] == edit_raw["tables"][tbl], (
                f"Edit changed table {tbl}"
            )
        assert orig_raw["tables"]["notes"] == noop_raw["tables"]["notes"], (
            "No-op changed notes table"
        )

        # Deterministic keyed comparison of notes table
        orig_notes = {row[0]: row for row in orig_raw["tables"]["notes"]}
        edit_notes = {row[0]: row for row in edit_raw["tables"]["notes"]}
        assert set(orig_notes.keys()) == set(edit_notes.keys()), (
            "Note ID set must be preserved"
        )

        changed_ids = [
            nid for nid in sorted(orig_notes) if orig_notes[nid] != edit_notes[nid]
        ]
        assert len(changed_ids) == 1, f"Expected 1 changed note, got {changed_ids}"
        target_nid = changed_ids[0]
        before_n = orig_notes[target_nid]
        after_n = edit_notes[target_nid]
        # (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
        assert before_n[0] == after_n[0], "Note id must be preserved"
        assert before_n[1] == after_n[1], "Note guid must be preserved"
        assert before_n[2] == after_n[2], "Note mid must be preserved"
        assert before_n[5] == after_n[5], "Note tags must be preserved"
        assert before_n[6] == '飲む\x1fto drink <span class="pos">(ichidan/godan verb)</span>'
        assert after_n[6] == '飲む\x1fto sip <span class="pos">(ichidan/godan verb)</span>'
        assert after_n[4] == -1, "Edited note usn must be -1"

        # 2. Clean 2-profile comparison in official Anki 26.9.4
        p1_dir = tmp_path / "p1"
        p2_dir = tmp_path / "p2"
        p1_dir.mkdir()
        p2_dir.mkdir()

        c1 = Collection(str(p1_dir / "collection.anki2"))
        c2 = Collection(str(p2_dir / "collection.anki2"))
        try:
            opts = ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True)
            c1.import_anki_package(
                ImportAnkiPackageRequest(package_path=str(orig_apkg), options=opts)
            )
            c2.import_anki_package(
                ImportAnkiPackageRequest(package_path=str(edit_apkg), options=opts)
            )

            s1 = snapshot_anki_profile(c1)
            s2 = snapshot_anki_profile(c2)

            assert s1["cards"] == s2["cards"], (
                f"Card schedules differ: {s1['cards']} vs {s2['cards']}"
            )
            assert s1["revlog"] == s2["revlog"], (
                "Revlog differs between original and edited imports"
            )
            assert s1["media"] == s2["media"], (
                "Imported media differs between original and edited"
            )
            assert len(s1["media"]) == 2, f"Expected 2 media files, got {s1['media']}"

            changed_guids = [
                nid for nid in s1["notes"] if s1["notes"][nid] != s2["notes"][nid]
            ]
            assert len(changed_guids) == 1, (
                f"Expected 1 changed note in Anki profile, got {changed_guids}"
            )
            nid = changed_guids[0]
            assert s2["notes"][nid]["flds"].endswith(
                'to sip <span class="pos">(ichidan/godan verb)</span>'
            )
        finally:
            c1.close()
            c2.close()

        # 3. Third profile: import original, review again, re-import edited with note update
        p3_dir = tmp_path / "p3"
        p3_dir.mkdir()
        c3 = Collection(str(p3_dir / "collection.anki2"))
        try:
            c3.import_anki_package(
                ImportAnkiPackageRequest(
                    package_path=str(orig_apkg),
                    options=ImportAnkiPackageOptions(
                        with_scheduling=True, with_deck_configs=True
                    ),
                )
            )
            before_cards_count = len(c3.db.list("SELECT id FROM cards"))
            before_revlog_count = len(c3.db.list("SELECT id FROM revlog"))

            es_did = c3.decks.id_for_name("Language::Spanish")
            assert es_did is not None
            c3.decks.select(es_did)
            queued = c3.sched.get_queued_cards(fetch_limit=10)
            assert len(queued.cards) > 0
            local_card = c3.get_card(queued.cards[0].card.id)
            local_card.start_timer()
            c3.sched.answer_card(
                c3.sched.build_answer(
                    card=local_card, states=queued.cards[0].states, rating=3
                )
            )
            mid_revlog_count = len(c3.db.list("SELECT id FROM revlog"))
            assert mid_revlog_count == before_revlog_count + 1

            # Re-import edited package updating notes without overwriting newer local scheduling
            c3.import_anki_package(
                ImportAnkiPackageRequest(
                    package_path=str(edit_apkg),
                    options=ImportAnkiPackageOptions(
                        update_notes=IMPORT_ANKI_PACKAGE_UPDATE_CONDITION_IF_NEWER,
                        with_scheduling=False,
                        with_deck_configs=False,
                    ),
                )
            )
            after_cards_count = len(c3.db.list("SELECT id FROM cards"))
            after_revlog_count = len(c3.db.list("SELECT id FROM revlog"))
            assert after_cards_count == before_cards_count, (
                "Re-import created duplicate cards!"
            )
            assert after_revlog_count == mid_revlog_count, (
                "Re-import lost local review history!"
            )

            updated_flds = c3.db.list("SELECT flds FROM notes")
            assert any(
                'to sip <span class="pos">(ichidan/godan verb)</span>' in f
                for f in updated_flds
            ), "Re-import did not update Back field"
        finally:
            c3.close()

    print("ALL CONTRACT & 3-PROFILE ANKI 26.9.4 IMPORT CHECKS PASSED")


if __name__ == "__main__":
    main()
