"""Validate the Instruments worksheet and generate a private psql import plan."""

import argparse
from collections import Counter
import hashlib
from io import BytesIO
import json
from pathlib import Path
import unicodedata

from openpyxl import load_workbook


COLUMNS = ("asset_tag", "name", "location", "status", "import_action", "notes_internal")
STATUSES = {"operational", "under_maintenance", "out_of_service"}


def load_instruments(content):
    workbook = load_workbook(BytesIO(content), read_only=True, data_only=False, keep_links=False)
    try:
        rows = workbook["Instruments"].iter_rows(min_col=1, max_col=len(COLUMNS))
        if tuple(cell.value for cell in next(rows)) != COLUMNS:
            raise ValueError("Unexpected Instruments headers.")
        records = []
        for number, cells in enumerate(rows, 2):
            if not any(cell.value is not None for cell in cells):
                continue
            fields = {}
            errors = []
            for field, cell in zip(COLUMNS[:5], cells):
                value = cell.value
                fields[field] = value.strip() if isinstance(value, str) else None
                if cell.data_type in {"f", "e"} or (value is not None and not isinstance(value, str)):
                    errors.append(f"{field} must be plain text")
                elif value and any(unicodedata.category(char) in {"Cc", "Cf", "Cs"} for char in value.strip()):
                    errors.append(f"{field} contains an invisible or control character")
            records.append((number, fields, errors))
        return records
    finally:
        workbook.close()


def validate(records):
    tag_counts = Counter(fields["asset_tag"].lower() for _, fields, _ in records if fields["asset_tag"])
    candidates = []
    invalid = []
    for number, fields, errors in records:
        if fields["name"] and not any(error.startswith("name ") for error in errors):
            continue
        tag, location, status = (fields[key] for key in ("asset_tag", "location", "status"))
        duplicate = bool(tag and tag_counts[tag.lower()] > 1)
        if not tag:
            errors.append("Asset tag is required")
        if not location:
            errors.append("Location is required")
        if status not in STATUSES:
            errors.append("Unsupported status")
        if fields["import_action"] != "create":
            errors.append("Expected create action")
        if duplicate:
            errors.append("Duplicate normalized source tag")
        if errors:
            invalid.append({"excel_row": number, "duplicate": duplicate, "reasons": errors})
        else:
            candidates.append({"excel_row": number, "asset_tag": tag, "location": location, "status": status})
    return candidates, invalid, len(tag_counts)


def make_sql(candidates, apply):
    payload = json.dumps(candidates, ensure_ascii=False).encode().hex()
    write = """
CREATE TEMP TABLE inserted_equipment ON COMMIT DROP AS
WITH inserted AS (
  INSERT INTO public.equipment (asset_tag, name, location, status)
  SELECT asset_tag, NULL, location, status FROM classified_equipment WHERE classification = 'new'
  ON CONFLICT DO NOTHING
  RETURNING id, asset_tag, name, location, status
)
SELECT * FROM inserted;

DO $$
BEGIN
  IF (SELECT count(*) FROM inserted_equipment) <>
     (SELECT count(*) FROM classified_equipment WHERE classification = 'new')
     OR EXISTS (
       SELECT 1 FROM classified_equipment c LEFT JOIN inserted_equipment i USING (asset_tag)
       WHERE c.classification = 'new'
         AND (i.id IS NULL OR i.name IS NOT NULL OR (i.location, i.status) IS DISTINCT FROM (c.location, c.status))
     )
     OR EXISTS (
       SELECT 1 FROM prior_equipment b LEFT JOIN public.equipment e USING (id)
       WHERE e.id IS NULL OR to_jsonb(e) IS DISTINCT FROM b.record
     ) THEN
    RAISE EXCEPTION 'Equipment import did not reconcile';
  END IF;
END;
$$;
""" if apply else """
CREATE TEMP TABLE inserted_equipment (LIKE public.equipment) ON COMMIT DROP;
"""
    lock = """
LOCK TABLE public.equipment IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT attnotnull FROM pg_attribute
      WHERE attrelid = 'public.equipment'::regclass AND attname = 'name')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.equipment'::regclass AND tgname = 'normalize_equipment_identity' AND tgenabled = 'O')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.equipment'::regclass) THEN
    RAISE EXCEPTION 'Expected equipment migration and RLS are required';
  END IF;
END;
$$;
""" if apply else ""
    return f"""BEGIN ISOLATION LEVEL {'READ COMMITTED' if apply else 'REPEATABLE READ'};
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
{lock}
CREATE TEMP TABLE prior_equipment ON COMMIT DROP AS
SELECT id, to_jsonb(e) AS record FROM public.equipment e;

CREATE TEMP TABLE classified_equipment ON COMMIT DROP AS
SELECT c.*, e.id AS existing_id,
  CASE WHEN e.id IS NULL THEN 'new'
       WHEN (e.name, e.location, e.status) IS NOT DISTINCT FROM (NULL::text, c.location, c.status) THEN 'existing'
       ELSE 'conflict'
  END AS classification
FROM jsonb_to_recordset(convert_from(decode('{payload}', 'hex'), 'UTF8')::jsonb)
  AS c(excel_row integer, asset_tag text, location text, status text)
LEFT JOIN public.equipment e ON lower(btrim(e.asset_tag)) = lower(c.asset_tag);
{write}
SELECT jsonb_build_object(
  'before', (SELECT count(*) FROM prior_equipment),
  'original_fingerprint', (SELECT md5(string_agg(md5(record::text), '' ORDER BY id)) FROM prior_equipment),
  'after', (SELECT count(*) FROM public.equipment),
  'new', count(*) FILTER (WHERE classification = 'new'),
  'existing', count(*) FILTER (WHERE classification = 'existing'),
  'conflicting', count(*) FILTER (WHERE classification = 'conflict'),
  'expected_after', (SELECT count(*) FROM prior_equipment) + count(*) FILTER (WHERE classification = 'new'),
  'inserted', (SELECT count(*) FROM inserted_equipment),
  'candidates', COALESCE(jsonb_agg(jsonb_build_object('excel_row', excel_row,
    'asset_tag', c.asset_tag, 'status', classification, 'equipment_id', COALESCE(i.id, existing_id))
    ORDER BY excel_row), '[]'::jsonb))
FROM classified_equipment c LEFT JOIN inserted_equipment i USING (asset_tag);
{'COMMIT' if apply else 'ROLLBACK'};
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--sha256", required=True, help="Previously approved workbook SHA-256")
    parser.add_argument("--private-dir", type=Path, required=True)
    parser.add_argument("--mode", choices=("plan", "apply"), default="plan")
    args = parser.parse_args()
    content = args.workbook.read_bytes()
    if hashlib.sha256(content).hexdigest() != args.sha256.lower():
        raise ValueError("Workbook checksum does not match the approved source.")
    records = load_instruments(content)
    candidates, invalid, unique_tags = validate(records)
    summary = {
        "source": len(records),
        "unique_tags": unique_tags,
        "named": len(records) - len(candidates) - len(invalid),
        "missing_name_candidates": len(candidates) + len(invalid),
        "valid": len(candidates),
        "invalid": len(invalid),
        "duplicates": sum(row["duplicate"] for row in invalid),
    }
    with (args.private_dir / f"unnamed-{args.mode}.sql").open("x", encoding="utf-8", newline="\n") as output:
        output.write(make_sql(candidates, args.mode == "apply"))
    with (args.private_dir / f"unnamed-{args.mode}-validation.json").open("x", encoding="utf-8") as output:
        json.dump({"summary": summary, "invalid": invalid}, output, indent=2)
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
