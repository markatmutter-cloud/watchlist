#!/bin/bash
# One-command setup of the residential Bonhams scrape host (B-25) on a Mac.
#
# This is the "fresh machine" path. Bonhams' lot pages 403 datacenter IPs, so
# they're scraped from a residential machine and pushed; this installs the
# launchd agent that does it. Idempotent — safe to re-run (to update the clone,
# regenerate the plist, or reload the agent).
#
# Fresh machine, from scratch:
#   git clone https://github.com/markatmutter-cloud/watchlist.git ~/watchlist-bonhams
#   bash ~/watchlist-bonhams/scripts/install_residential_host.sh
#
# Portable: uses $HOME / your uid, so it works for any user on any Mac — the
# Pi/Mac-mini "host swap" is just running this there. See
# scripts/RESIDENTIAL_SCRAPE_SETUP.md for the why and how-to-operate.
set -euo pipefail

REPO_URL="https://github.com/markatmutter-cloud/watchlist.git"
CLONE_DIR="$HOME/watchlist-bonhams"          # dedicated clone; only ever on main
LABEL="com.thewatchlist.bonhams-scrape"
LIVE_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/Library/Logs"
WRAPPER="$CLONE_DIR/scripts/bonhams_residential_scrape.sh"
VENV="$HOME/.watchlist-venv"                  # bonhams_residential_scrape.sh looks here

echo "▶ Residential Bonhams scrape host — install (B-25)"

# 1. Dedicated clone on main. The agent runs here, never your working copy.
if [ ! -d "$CLONE_DIR/.git" ]; then
  echo "▶ cloning → $CLONE_DIR"
  git clone "$REPO_URL" "$CLONE_DIR"
else
  echo "▶ updating existing clone at $CLONE_DIR"
  git -C "$CLONE_DIR" checkout main
  git -C "$CLONE_DIR" pull --rebase --autostash origin main
fi

# Clean commit identity for the automated pushes (local to this clone only —
# avoids git's auto-config warning + the ugly host-derived email).
git -C "$CLONE_DIR" config user.name  "watchlist residential scraper"
git -C "$CLONE_DIR" config user.email "scraper@the-watch-list.app"

# 2. Can this machine push? Check now: every tick ends in a push, and finding
#    out from a log file hours later is how a host goes quiet unnoticed.
echo "▶ checking this Mac can push to GitHub"
can_push() { GIT_TERMINAL_PROMPT=0 git -C "$CLONE_DIR" push --dry-run origin main >/dev/null 2>&1; }
if ! can_push; then
  GH="$(command -v gh || true)"; [ -n "$GH" ] || GH=/opt/homebrew/bin/gh
  if [ -x "$GH" ]; then
    "$GH" auth status -h github.com >/dev/null 2>&1 || "$GH" auth login -h github.com -p https -w || true
    "$GH" auth setup-git -h github.com || true
  fi
  can_push || { echo "✗ this Mac can't push to the watchlist repo. Sign in with: gh auth login"; exit 1; }
fi
echo "  yes"

# 3. Dependencies, in their own environment outside the clone.
#
#   - curl-cffi   Bonhams' Chrome-TLS fetch.
#   - playwright  Watches of Lancashire. Its Cloudflare block is a MANAGED
#                 challenge, which only a real browser passes (B-99).
#
# NOT macOS's own /usr/bin/python3: that is 3.9, and the pinned playwright needs
# 3.10+, so pip refused the whole requirements file there.
find_python() {
  local p
  for p in /opt/homebrew/bin/python3.1{4,3,2,1,0} /usr/local/bin/python3.1{4,3,2,1,0} \
           /opt/homebrew/bin/python3 /usr/local/bin/python3 "$(command -v python3 || true)"; do
    [ -x "$p" ] && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null && { echo "$p"; return; }
  done
  return 1
}
if ! PYBASE="$(find_python)"; then
  BREW="$(command -v brew || true)"; [ -n "$BREW" ] || BREW=/opt/homebrew/bin/brew
  [ -x "$BREW" ] || { echo "✗ needs Python 3.10 or newer: install it from python.org, then re-run"; exit 1; }
  echo "▶ installing Python 3.12 (Homebrew)"
  "$BREW" install python@3.12
  PYBASE="$(find_python)" || { echo "✗ still no Python 3.10+"; exit 1; }
fi
echo "▶ installing the scrapers' tools ($("$PYBASE" --version))"
"$PYBASE" -m venv --clear "$VENV"
PY="$VENV/bin/python"
"$PY" -m pip install -q -r "$CLONE_DIR/requirements-residential.txt"
"$PY" -c "import curl_cffi, playwright"
# The browser is a separate download from the pip package.
"$PY" -m playwright install chromium

# 4. Generate the live plist from the repo template, rewriting the template's
#    /Users/markmutter paths to THIS machine's $HOME (portable across machines).
echo "▶ writing $LIVE_PLIST"
mkdir -p "$HOME/Library/LaunchAgents" "$LOGDIR"
sed "s|/Users/markmutter|$HOME|g" "$CLONE_DIR/scripts/$LABEL.plist" > "$LIVE_PLIST"

# 5. (Re)load the LaunchAgent.
echo "▶ loading LaunchAgent ($LABEL)"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$LIVE_PLIST"
launchctl enable "gui/$(id -u)/$LABEL" 2>/dev/null || true

# 6. One real run now (watch for a first-time keychain prompt allowing git push).
echo "▶ first real run (can take several minutes)"
bash "$WRAPPER" || echo "  (one of the sources failed; see below)"
echo "── what happened ──"
tail -n 25 "$LOGDIR/watchlist-bonhams-scrape.log"

echo ""
echo "✓ Installed. Agent ticks hourly; the scraper self-throttles (≈6h normal,"
echo "  hourly near a sale's close)."
echo "  Logs:   tail -f $LOGDIR/watchlist-bonhams-scrape.log"
echo "  Status: launchctl print gui/$(id -u)/$LABEL | head -20"
echo "  Remove: bash $CLONE_DIR/scripts/uninstall_residential_host.sh"
