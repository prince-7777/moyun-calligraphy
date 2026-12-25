#!/usr/bin/env python3
"""
CI Integrity Validator for MoYun Calligraphy
Validates all JSON data files, shard integrity, master ID references, and license attributions.
"""

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
IDX = DATA / "idx"


def fail(msg: str):
    print(f"[FAIL] {msg}", file=sys.stderr)
    sys.exit(1)


def main():
    # 1. Core JSONs parse cleanly
    required_json = [
        DATA / "masters.json",
        DATA / "masterworks.json",
        DATA / "roadmap.json",
        DATA / "s2t.json",
        DATA / "homographs.json",
        DATA / "issues-snapshot.json",
        IDX / "meta.json",
    ]
    loaded = {}
    for p in required_json:
        if not p.is_file():
            fail(f"Missing required data file: {p}")
        try:
            loaded[p.name] = json.loads(p.read_text(encoding="utf-8"))
        except Exception as e:
            fail(f"Invalid JSON in {p}: {e}")

    masters = loaded["masters.json"]
    masterworks = loaded["masterworks.json"]
    meta = loaded["meta.json"]

    # 2. Verify master IDs unique and authentic shards exist
    master_ids = [m["id"] for m in masters]
    if len(master_ids) != len(set(master_ids)):
        fail("Duplicate master IDs found in masters.json")

    auth_indices = sorted(m["styleIndex"] for m in masters if m.get("sourceType") == "authentic")
    expected_indices = list(range(len(meta["styles"])))
    if auth_indices != expected_indices:
        fail(f"Authentic style indices mismatch: {auth_indices} vs {expected_indices}")

    # 3. Verify all 19 master shards and 16 char hash buckets exist & match total count
    total_m_refs = 0
    for sid in expected_indices:
        sp = IDX / f"m{sid}.json"
        if not sp.is_file():
            fail(f"Missing master shard: {sp}")
        shard = json.loads(sp.read_text(encoding="utf-8"))
        total_m_refs += sum(len(v) for v in shard.values())

    total_c_refs = 0
    total_chars = 0
    for b in range(16):
        bp = IDX / f"c{b:x}.json"
        if not bp.is_file():
            fail(f"Missing char bucket shard: {bp}")
        bucket = json.loads(bp.read_text(encoding="utf-8"))
        total_chars += len(bucket)
        for smap in bucket.values():
            total_c_refs += sum(len(v) for v in smap.values())

    if total_m_refs != total_c_refs or total_m_refs < 100000:
        fail(f"Shard reference count mismatch: master={total_m_refs}, char={total_c_refs}")

    # 4. Verify every masterwork references a valid masterId
    id_set = set(master_ids)
    for mw in masterworks:
        if mw.get("masterId") not in id_set:
            fail(f"Masterwork {mw.get('id')} references unknown masterId {mw.get('masterId')}")

    # 5. Verify LICENSE preserves third-party open data attributions
    lic = (ROOT / "LICENSE").read_text(encoding="utf-8")
    for kw in ("MIT License", "Apache License 2.0", "SIL Open Font License"):
        if kw not in lic:
            fail(f"LICENSE missing required attribution keyword: {kw}")

    print(
        f"[OK] All data validated: {len(masters)} masters, {len(masterworks)} masterworks, "
        f"{total_chars} chars, {total_m_refs} authentic glyph refs across {len(expected_indices)}+16 shards."
    )


if __name__ == "__main__":
    main()
