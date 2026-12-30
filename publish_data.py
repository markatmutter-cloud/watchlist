#!/usr/bin/env python3
"""Upload public/*.json to Cloudflare R2, so fresh data doesn't need a site deploy.

Why: every scrape commit used to redeploy the whole ~146 MB site on Vercel, about
16 times a day, which filled the free plan's 10 GB of deployment storage.

- Files are gzipped (deterministically) and only changed ones are sent.
- `manifest.json` goes LAST, so it never describes files that aren't there yet.
- `--check` downloads every object back and compares it with public/, byte for byte.
- Nothing is ever deleted from the bucket.

Run: python3 publish_data.py [--check]
Needs: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (GitHub secrets).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

BUCKET = "watchlist-data"
PUBLIC = Path(__file__).resolve().parent / "public"
MANIFEST = "manifest.json"
# The site's own web-app manifest and scraper memory: neither is app data.
SKIP = {"manifest.json", "state.json", "auctions_state.json"}


def data_files(public: Path = PUBLIC) -> list[Path]:
    return sorted(p for p in public.glob("*.json") if p.name not in SKIP)


def pack(raw: bytes) -> bytes:
    """gzip with no timestamp, so the same data always gives the same bytes."""
    return gzip.compress(raw, compresslevel=9, mtime=0)


def client():
    import boto3
    from botocore.config import Config

    missing = [k for k in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
               if not os.environ.get(k, "").strip()]
    if missing:
        sys.exit(f"✗ missing GitHub secret(s): {', '.join(missing)}")
    return boto3.client(
        "s3",
        endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID'].strip()}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"].strip(),
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"].strip(),
        region_name="auto",
        config=Config(retries={"max_attempts": 5, "mode": "standard"},
                      request_checksum_calculation="when_required",
                      response_checksum_validation="when_required"),
    )


def remote_etags(s3) -> dict[str, str]:
    out: dict[str, str] = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        for obj in page.get("Contents", []):
            out[obj["Key"]] = obj["ETag"].strip('"')
    return out


def put(s3, key: str, body: bytes) -> None:
    s3.put_object(Bucket=BUCKET, Key=key, Body=body, ContentType="application/json",
                  ContentEncoding="gzip", CacheControl="no-cache")


def publish(s3, public: Path = PUBLIC, commit: str = "") -> list[str]:
    """Upload what changed -> the keys sent (manifest excluded)."""
    files = data_files(public)
    if not files:
        sys.exit("✗ no data files found; refusing to publish an empty set")
    have = remote_etags(s3)
    sent, listing = [], {}
    for path in files:
        raw = path.read_bytes()
        json.loads(raw)  # a truncated file must never replace a good one
        body = pack(raw)
        listing[path.name] = {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
        # A single-part upload's ETag is the MD5 of its body.
        if have.get(path.name) != hashlib.md5(body).hexdigest():
            put(s3, path.name, body)
            sent.append(path.name)
    if sent or MANIFEST not in have:
        put(s3, MANIFEST, pack(json.dumps({
            "published_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "commit": commit, "files": listing}, indent=1).encode()))
    return sent


def check(s3, public: Path = PUBLIC) -> list[str]:
    """Names whose copy in R2 is missing or differs from public/."""
    bad = []
    for path in data_files(public):
        try:
            body = s3.get_object(Bucket=BUCKET, Key=path.name)["Body"].read()
            if gzip.decompress(body) != path.read_bytes():
                bad.append(path.name)
        except Exception as e:  # missing object, bad gzip
            bad.append(f"{path.name} ({type(e).__name__})")
    return bad


def main() -> None:
    s3 = client()
    if "--check" in sys.argv[1:]:
        bad = check(s3)
        total = len(data_files())
        if bad:
            sys.exit(f"✗ {len(bad)} of {total} files differ: {', '.join(bad)}")
        print(f"✓ all {total} files in R2 match public/ exactly")
        return
    commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    sent = publish(s3, commit=commit)
    print(f"✓ sent {len(sent)} of {len(data_files())} files" + (f": {', '.join(sent)}" if sent else ""))


if __name__ == "__main__":
    main()
