"""publish_data.py against an in-memory stand-in for the bucket."""
import gzip
import hashlib
import io
import json

import pytest

import publish_data as pd


class FakeS3:
    def __init__(self):
        self.store, self.puts = {}, []

    def get_paginator(self, _):
        store = self.store

        class P:
            def paginate(self, Bucket):
                yield {"Contents": [{"Key": k, "ETag": f'"{hashlib.md5(v).hexdigest()}"'}
                                    for k, v in store.items()]}
        return P()

    def put_object(self, Key, Body, ContentEncoding, **kw):
        assert ContentEncoding == "gzip"
        self.store[Key] = Body
        self.puts.append(Key)

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.store[Key])}


@pytest.fixture
def public(tmp_path):
    for name, data in {"listings_live.json": [1], "auctions.json": {"a": 1},
                       "manifest.json": {"name": "web app"}, "state.json": {}}.items():
        (tmp_path / name).write_text(json.dumps(data))
    return tmp_path


def test_uploads_app_data_only_and_the_manifest_last(public):
    s3 = FakeS3()
    assert pd.publish(s3, public) == ["auctions.json", "listings_live.json"]
    assert s3.puts == ["auctions.json", "listings_live.json", "manifest.json"]
    files = json.loads(gzip.decompress(s3.store["manifest.json"]))["files"]
    assert set(files) == {"auctions.json", "listings_live.json"}, "ours, not the web-app manifest"
    assert pd.check(s3, public) == []


def test_sends_nothing_when_nothing_changed_then_only_the_changed_file(public):
    s3 = FakeS3()
    pd.publish(s3, public)
    s3.puts.clear()
    assert pd.publish(s3, public) == [] and s3.puts == []
    (public / "auctions.json").write_text('{"a": 2}')
    assert pd.publish(s3, public) == ["auctions.json"]


def test_a_truncated_file_never_replaces_a_good_one(public):
    s3 = FakeS3()
    pd.publish(s3, public)
    good = s3.store["listings_live.json"]
    (public / "listings_live.json").write_text("[1, 2")
    with pytest.raises(ValueError):
        pd.publish(s3, public)
    assert s3.store["listings_live.json"] == good


def test_check_reports_missing_and_different_files(public):
    s3 = FakeS3()
    pd.publish(s3, public)
    s3.store["auctions.json"] = pd.pack(b"{}")
    del s3.store["listings_live.json"]
    bad = pd.check(s3, public)
    assert bad[0] == "auctions.json" and bad[1].startswith("listings_live.json")


def test_an_empty_folder_is_refused(tmp_path):
    with pytest.raises(SystemExit):
        pd.publish(FakeS3(), tmp_path)


def test_missing_secrets_are_named(monkeypatch):
    pytest.importorskip("boto3")
    for k in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(k, raising=False)
    with pytest.raises(SystemExit, match="R2_ACCOUNT_ID"):
        pd.client()
