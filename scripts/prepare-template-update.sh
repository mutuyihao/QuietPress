#!/usr/bin/env bash
# Apply an official release's delta on a clean downstream checkout. The caller
# fetches upstream and owns branch creation, commits and PRs.
set -euo pipefail

release=$(git rev-parse --verify "${1:?Provide the fetched release commit}^{commit}")
if [[ -n $(git status --porcelain) ]]; then
  echo "Start from a clean checkout before applying a template update." >&2
  exit 1
fi

if [[ -f .quietpress-upstream ]]; then
  base=$(cat .quietpress-upstream)
elif [[ -n ${QUIETPRESS_UPSTREAM_BASE:-} ]]; then
  base=$QUIETPRESS_UPSTREAM_BASE
elif base=$(git merge-base HEAD "$release"); then
  :
else
  # Vercel can create an independent snapshot with the same tree but new history.
  root=$(git rev-list --first-parent --max-parents=0 HEAD)
  tree=$(git rev-parse "$root^{tree}")
  base=$(git log --format='%H %T' "${2:-$release}" | awk -v tree="$tree" '$2 == tree && !found {print $1; found=1}')
fi

if [[ ! $base =~ ^[a-fA-F0-9]{40}$ ]] || ! git cat-file -e "$base^{commit}"; then
  echo "Set QUIETPRESS_UPSTREAM_BASE to the full original upstream commit used for this installation." >&2
  exit 1
fi

if git merge-base --is-ancestor "$release" "$base"; then
  echo "This installation already includes the requested release."
  exit 0
fi
if ! git merge-base --is-ancestor "$base" "$release"; then
  echo "The installed base and this release have diverged. Review the upstream history manually." >&2
  exit 1
fi
if ! git diff --quiet "$base" "$release"; then
  git diff --no-renames --binary --full-index "$base" "$release" | git apply --3way --index
fi
printf '%s\n' "$release" > .quietpress-upstream
git add -- .quietpress-upstream
