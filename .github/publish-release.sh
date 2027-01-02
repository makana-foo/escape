#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: bash .github/publish-release.sh ARTIFACT_DIR" >&2
  exit 1
fi
: "${TAG:?TAG is required}" "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
if [[ "$TAG" != v* ]]; then
  echo "Not a release tag: $TAG" >&2
  exit 1
fi

artifact_dir=$1
archives=(
  escape-linux-x86_64.tar.gz
  escape-linux-aarch64.tar.gz
  escape-macos-aarch64.tar.gz
  escape-wasm32-wasi.tar.gz
  escape-evaluator.tgz
)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

existing=false
asset_names=''
if asset_names=$(gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name' 2>"$tmp/view.err"); then
  existing=true
else
  status=$?
  # Only the CLI's specific missing-release diagnostic permits creation.
  if [[ $(<"$tmp/view.err") != 'release not found' ]]; then
    cat "$tmp/view.err" >&2
    exit "$status"
  fi
fi

missing=()
download_patterns=()
sources=()
for archive in "${archives[@]}"; do
  # Released bytes take precedence over a local rebuild of the same platform.
  if [[ $'\n'"$asset_names"$'\n' == *$'\n'"$archive"$'\n'* ]]; then
    download_patterns+=(--pattern "$archive")
    sources+=("$tmp/$archive")
  elif [[ -f "$artifact_dir/$archive" ]]; then
    missing+=("$artifact_dir/$archive")
    sources+=("$artifact_dir/$archive")
  fi
done

if (( ${#sources[@]} == 0 )); then
  echo "No release archives available for $TAG" >&2
  exit 1
fi

if (( ${#download_patterns[@]} )); then
  gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --dir "$tmp" "${download_patterns[@]}"
fi

# Hash the bytes but record only the basename, in a stable platform order.
for source_file in "${sources[@]}"; do
  digest=$(sha256sum < "$source_file")
  printf '%s  %s\n' "${digest%% *}" "${source_file##*/}"
done > "$tmp/SHA256SUMS"

if [[ "$existing" == false ]]; then
  # GitHub's generated notes follow those written for the version, if there are any.
  notes=(--generate-notes)
  written=".github/release-notes/$TAG.md"
  if [[ -f "$written" ]]; then notes+=(--notes-file "$written"); fi
  gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --verify-tag "${notes[@]}" "${missing[@]}" "$tmp/SHA256SUMS"
else
  if (( ${#missing[@]} )); then
    gh release upload "$TAG" --repo "$GITHUB_REPOSITORY" "${missing[@]}"
  fi
  # Refresh even when no archives were added: a previous run may have stopped
  # after uploading archives but before updating their checksums.
  gh release upload "$TAG" --repo "$GITHUB_REPOSITORY" --clobber "$tmp/SHA256SUMS"
fi
