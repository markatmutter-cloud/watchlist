"""Which commits deploy the site (scripts/vercel_ignore.sh), and that every
workflow writing public data is followed by an upload to R2."""
import os
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "vercel_ignore.sh"
WORKFLOWS = ROOT / ".github" / "workflows"
T0 = 1_800_000_000


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "r"
    r.mkdir()

    def commit(files, at=T0):
        for f in files:
            (r / f).parent.mkdir(parents=True, exist_ok=True)
            with open(r / f, "a") as fh:
                fh.write("x\n")
        env = {**os.environ, "GIT_COMMITTER_DATE": f"{at} +0000", "GIT_AUTHOR_DATE": f"{at} +0000"}
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
        subprocess.run([*git, "add", "-A"], cwd=r, check=True)
        subprocess.run([*git, "commit", "-qm", "c"], cwd=r, check=True, env=env)
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=r, check=True,
                              capture_output=True, text=True).stdout.strip()

    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=r, check=True)
    subprocess.run(["git", "config", "uploadpack.allowAnySHA1InWant", "true"], cwd=r, check=True)
    return r, commit


def deploys(cwd, prev, env="production", url="/nonexistent"):
    p = subprocess.run(["bash", str(SCRIPT)], cwd=cwd, capture_output=True, text=True,
                       env={**os.environ, "VERCEL_ENV": env, "VERCEL_GIT_PREVIOUS_SHA": prev,
                            "WATCHLIST_REPO_URL": str(url)})
    assert p.returncode in (0, 1), p.stderr
    return p.returncode == 1


def test_a_data_commit_does_not_deploy(repo):
    r, commit = repo
    live = commit(["src/App.js"])
    commit(["public/listings_live.json", "data/x.csv", "public/state.json"], T0 + 3600)
    assert not deploys(r, live)


@pytest.mark.parametrize("path", ["src/App.js", "api/share.js", "public/index.html", "public/manifest.json",
                                  "public/sub/x.json", "vercel.json", "package.json"])
def test_a_site_change_deploys_even_mixed_with_data(repo, path):
    r, commit = repo
    live = commit(["README.md"])
    commit([path, "public/auctions.json"], T0 + 60)
    assert deploys(r, live)


def test_a_data_commit_landing_on_an_undeployed_fix_still_deploys(repo):
    r, commit = repo
    live = commit(["README.md"])
    commit(["src/App.js"], T0 + 60)
    commit(["public/auctions.json"], T0 + 120)
    assert deploys(r, live)


def test_the_backup_copy_is_refreshed_daily(repo):
    r, commit = repo
    live = commit(["README.md"])
    commit(["public/auctions.json"], T0 + 86400)
    assert deploys(r, live)


def test_unknowns_build(repo):
    r, commit = repo
    live = commit(["README.md"])
    commit(["public/auctions.json"], T0 + 60)
    assert deploys(r, "")
    assert deploys(r, "0" * 40)
    assert deploys(r, live, env="preview")


def test_the_live_commit_is_fetched_when_the_clone_is_too_shallow(repo, tmp_path):
    r, commit = repo
    live = commit(["README.md"])
    for i in range(1, 4):
        commit(["public/auctions.json"], T0 + i)
    subprocess.run(["git", "clone", "-q", "--depth=1", f"file://{r}", str(tmp_path / "shallow")], check=True)
    assert not deploys(tmp_path / "shallow", live, url=f"file://{r}")


def test_every_workflow_that_commits_public_data_triggers_an_upload():
    """Its push can't start another workflow, so one missing here never reaches
    the app: no deploy follows it either."""
    listed = (WORKFLOWS / "publish-data.yml").read_text()
    missing = []
    for f in sorted(WORKFLOWS.glob("*.yml")):
        text = f.read_text()
        if re.search(r"git add[^&]*?public/", text):
            name = re.search(r"^name:\s*(.+)$", text, re.M)[1].strip().strip('"')
            if f'- "{name}"' not in listed:
                missing.append(name)
    assert missing == []
