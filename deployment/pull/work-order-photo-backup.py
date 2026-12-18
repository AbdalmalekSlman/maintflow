#!/usr/bin/env python3
"""Copy or verify the photo component of a private MaintFlow recovery point."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

BUCKET = "work-order-photos"
LIMIT = 1_000_000
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
OBJECT = re.compile(rf"work-orders/{UUID}/{UUID}\.webp", re.ASCII)
PROJECT = re.compile(r"https://[a-z0-9]{20}\.supabase\.co", re.ASCII)
LOCAL = re.compile(r"http://127\.0\.0\.1:[0-9]{1,5}", re.ASCII)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def inventory(file):
    document = json.loads(file.read_text(encoding="utf-8"))
    if document["bucket"] != {"public": False, "limit": LIMIT, "types": ["image/webp"]}:
        raise ValueError("Unexpected private bucket configuration.")
    if document["other_object_count"] != 0 or document["orphan_count"] != 0:
        raise ValueError("Storage contains out-of-scope or unmatched objects.")
    seen = set()
    expected = {}
    for row in document["photos"]:
        path = row["path"]
        if (not OBJECT.fullmatch(path) or path in seen or type(row["bytes"]) is not int
                or not 1 <= row["bytes"] <= LIMIT or not re.fullmatch(r"[0-9a-f]{64}", row["digest"])
                or row["state"] not in {"ready", "deleted", "pending", "abandoned"}
                or type(row["present"]) is not bool):
            raise ValueError("Invalid attachment inventory.")
        seen.add(path)
        if row["present"]:
            expected[path] = row
        elif row["state"] in {"ready", "deleted"}:
            raise ValueError("A retained attachment is missing its object.")
    return expected


def verify(data, row):
    if len(data) != row["bytes"] or hashlib.sha256(data).hexdigest() != row["digest"]:
        raise ValueError("Attachment size or digest mismatch.")


def copy_objects(mode, destination, source, expected):
    if mode == "export":
        destination.mkdir(mode=0o700)
    else:
        if destination.is_symlink() or not destination.is_dir():
            raise ValueError("Expected a private recovery directory.")
        files = {entry.relative_to(destination).as_posix()
                 for entry in destination.rglob("*") if entry.is_file() or entry.is_symlink()}
        if files != set(expected) or any(entry.is_symlink() for entry in destination.rglob("*")):
            raise ValueError("Recovered photo files do not match the inventory.")
        for path, row in expected.items():
            with (destination / path).open("rb") as recovered:
                verify(recovered.read(LIMIT + 1), row)

    url = source + "/storage/v1/object/"
    if mode != "verify":
        key = sys.stdin.readline().strip()
        if not key or (not key.startswith("sb_secret_") and not LOCAL.fullmatch(source)):
            raise ValueError("Expected a protected Storage credential on stdin.")
        headers = {"apikey": key}
        if not key.startswith("sb_secret_"):
            headers["Authorization"] = "Bearer " + key
        request = build_opener(NoRedirect()).open
    for path, row in expected.items():
        file = destination / path
        if mode == "export":
            with request(Request(url + "authenticated/" + BUCKET + "/" + path, headers=headers), timeout=30) as reply:
                data = reply.read(LIMIT + 1)
            verify(data, row)
            file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with file.open("xb") as output:
                output.write(data)
        elif mode == "restore":
            with file.open("rb") as recovered:
                data = recovered.read(LIMIT + 1)
            verify(data, row)
            upload = Request(url + BUCKET + "/" + path, method="POST", data=data, headers={
                **headers, "Content-Type": "image/webp", "x-upsert": "false",
            })
            with request(upload, timeout=30):
                pass
            with request(Request(url + "authenticated/" + BUCKET + "/" + path, headers=headers), timeout=30) as reply:
                verify(reply.read(LIMIT + 1), row)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("export", "verify", "restore"))
    parser.add_argument("inventory", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--endpoint", default="")
    args = parser.parse_args()
    os.umask(0o077)
    if args.mode == "restore" and not LOCAL.fullmatch(args.endpoint):
        parser.error("Restore requires a disposable loopback Storage endpoint.")
    if args.mode == "export" and not (LOCAL.fullmatch(args.endpoint) or PROJECT.fullmatch(args.endpoint)):
        parser.error("Export requires the approved Supabase project endpoint.")
    try:
        objects = inventory(args.inventory)
        copy_objects(args.mode, args.directory, args.endpoint, objects)
    except HTTPError as error:
        sys.exit(f"Photo {args.mode} failed (HTTP {error.code}).")
    except (OSError, TypeError, KeyError, ValueError):
        sys.exit(f"Photo {args.mode} failed validation or connection. No recovery point verified.")
    print(f"Photo {args.mode} verified {len(objects)} objects.")


if __name__ == "__main__":
    main()
