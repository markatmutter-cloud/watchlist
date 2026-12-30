#!/bin/bash
# Vercel's "ignored build step" (vercel.json). Exit 0 = skip the deploy, 1 = build.
#
# Scrape commits only change data, and the app reads data from R2, so they don't
# need a deploy. One still goes out about once a day, to keep the site's backup
# copy (and the share cards' first lookup) from getting old.
#
# Anything unexpected builds: a wasted deploy is cheap, a skipped fix is not.
REPO="${WATCHLIST_REPO_URL:-https://github.com/markatmutter-cloud/watchlist.git}"
prev="$VERCEL_GIT_PREVIOUS_SHA" # what is live now, so a code change can't be skipped by a later data commit
build() { echo "build: $1"; exit 1; }

[ "$VERCEL_ENV" = "production" ] || build "not production"
[ -n "$prev" ] || build "no previous deploy to compare with"
# Vercel clones only the last few commits; the live one is often older.
git cat-file -e "$prev^{commit}" 2>/dev/null || git fetch -q --depth=1 "$REPO" "$prev" 2>/dev/null \
  || build "can't fetch the live commit"

age=$(( $(git show -s --format=%ct HEAD) - $(git show -s --format=%ct "$prev") )) || build "no commit dates"
[ "$age" -lt 86400 ] || build "the backup copy is over a day old"

changed=$(git diff --name-only "$prev" HEAD) || build "can't compare"
code=$(echo "$changed" | grep -vE '^(data/|reference_sources/|docs/|public/[^/]+\.json$)|^$')
# The web-app manifest is part of the site, not data.
echo "$changed" | grep -qx 'public/manifest.json' && code="public/manifest.json $code"
[ -z "$code" ] || build "$(echo "$code" | head -3 | tr '\n' ' ')"
echo "skip: only data changed since the live deploy"
exit 0
