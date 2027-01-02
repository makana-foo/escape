#!/usr/bin/env bash
# Publishes the evaluator archive of a GitHub release to the registry in its package.json.
set -euo pipefail

: "${TAG:?TAG is required}" "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

archive=escape-evaluator.tgz
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

asset_names=$(gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')
if [[ $'\n'"$asset_names"$'\n' != *$'\n'"$archive"$'\n'* ]]; then
  echo "$TAG has no $archive yet, so there is no npm package to publish"
  exit 0
fi

# Publish the released bytes, which a rebuild on a later run may not match.
gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --dir "$tmp" --pattern "$archive"
package=$(tar -xOzf "$tmp/$archive" package/package.json | jq -r '"\(.name)@\(.version)"')

if published=$(npm view "$package" version 2>"$tmp/view.err"); then
  if [[ -n "$published" ]]; then
    echo "$package is already published"
    exit 0
  fi
elif ! grep -q 'code E404' "$tmp/view.err"; then
  cat "$tmp/view.err" >&2
  exit 1
fi

npm publish "$tmp/$archive"
