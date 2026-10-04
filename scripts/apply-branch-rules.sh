#!/usr/bin/env bash
# Create or update the repository rulesets in .github/rulesets/ (main protection + all branches).
# Needs the GitHub CLI signed in as a repo admin. Private repositories on personal accounts need
# GitHub Pro (or Team/Enterprise) for rulesets — GitHub answers HTTP 403 otherwise.
set -euo pipefail
repo="${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
dir="$(cd "$(dirname "$0")/../.github/rulesets" && pwd)"
for file in "$dir"/*.json; do
  name="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["name"])' "$file")"
  id="$(gh api "repos/$repo/rulesets" -q ".[] | select(.name == \"$name\") | .id" || true)"
  if [ -n "$id" ]; then
    gh api -X PUT "repos/$repo/rulesets/$id" --input "$file" > /dev/null && echo "updated: $name"
  else
    gh api -X POST "repos/$repo/rulesets" --input "$file" > /dev/null && echo "created: $name"
  fi
done
