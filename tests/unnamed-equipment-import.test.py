"""Exercise the importer with a synthetic workbook, never a production roster."""

from io import BytesIO
from pathlib import Path
import runpy
import sys

from openpyxl import Workbook


importer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "deployment/import-unnamed-equipment.py"))
book = Workbook()
sheet = book.active
sheet.title = "Instruments"
sheet.append(list(importer["COLUMNS"]))
sheet.append(["IMPORT-A", None, "Fixture", "operational", "create", "=1+2"])
sheet.append(["IMPORT-B", "   ", "Fixture", "operational", "create"])
sheet.append(["IMPORT-CONFLICT", None, "Fixture", "operational", "create"])
sheet.append(["IMPORT-DUP", None, "Fixture", "operational", "create"])
sheet.append([" import-dup ", "Already named", "Fixture", "operational", "create"])
sheet.append(["IMPORT-FORMULA", "=1+2", "Fixture", "operational", "create"])
sheet.append(["IMPORT-INVALID", None, "Fixture", "unknown", "create"])
book.create_sheet("Employees").append(["Ignored"])

raw = BytesIO()
book.save(raw)
candidates, invalid, unique = importer["validate"](importer["load_instruments"](raw.getvalue()))
assert [row["asset_tag"] for row in candidates] == ["IMPORT-A", "IMPORT-B", "IMPORT-CONFLICT"]
assert len(invalid) == 3 and unique == 6
assert any(row["duplicate"] for row in invalid)
assert any("name must be plain text" in row["reasons"] for row in invalid)
assert any("Unsupported status" in row["reasons"] for row in invalid)

if len(sys.argv) == 2:
    output = Path(sys.argv[1])
    for mode in ("plan", "apply"):
        (output / f"unnamed-equipment-fixture-{mode}.sql").write_text(
            importer["make_sql"](candidates, mode == "apply"), encoding="utf-8", newline="\n",
        )

print("Workbook validation passed for blank names, duplicates, formulas, notes, worksheet scope, and invalid statuses.")
