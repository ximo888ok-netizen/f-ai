#!/usr/bin/env bash
set -euo pipefail

TAG="${1:-template-library-v1}"
REPO="ximo888ok-netizen/f-ai"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PARTS=(
  "media-part1-vertical-categories.tar"
  "media-part2-general-poster.tar"
  "media-part3-general-visual.tar"
  "media-part4-general-bg-banner.tar"
  "media-part5-videos.tar"
)

echo "Downloading media bundles from GitHub Release $TAG ($REPO)..."
if command -v gh >/dev/null 2>&1; then
  gh release download "$TAG" --repo "$REPO" --dir "$TMP_DIR" --clobber
else
  for f in "SHA256SUMS.txt" "${PARTS[@]}"; do
    echo "Fetching $f..."
    curl -fL --retry 3 -o "$TMP_DIR/$f" "https://github.com/$REPO/releases/download/$TAG/$f"
  done
fi

echo "Verifying checksums..."
(cd "$TMP_DIR" && sha256sum -c SHA256SUMS.txt)

echo "Extracting into $SCRIPT_DIR..."
for f in "${PARTS[@]}"; do
  tar -xf "$TMP_DIR/$f" -C "$SCRIPT_DIR"
done

echo "Done! Restored media files into $SCRIPT_DIR"
