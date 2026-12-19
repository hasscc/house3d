#!/bin/sh
# Builds the House 3D web app and copies the static bundle into
# custom_components/house3d/frontend/ (gitignored).
#
# Usage:
#   tools/build_integration.sh [--ci] [--zip <path/to/house3d.zip>]
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB="$ROOT/web"
INT="$ROOT/custom_components/house3d"
FRONT="$INT/frontend"

USE_CI=0
ZIP_OUT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --ci) USE_CI=1 ;;
    --zip)
      shift
      ZIP_OUT="${1:?--zip requires an output path}"
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
  shift
done

cd "$WEB"
if [ "$USE_CI" -eq 1 ]; then
  npm ci --no-audit --no-fund
fi
npm run build

rm -rf "$FRONT"
mkdir -p "$FRONT"
cp -R "$WEB/dist/." "$FRONT/"
# Never bundle local private plans if any exist in dist/plans
rm -f "$FRONT/plans/home.json"

echo "Synced web/dist -> custom_components/house3d/frontend/"

if [ -n "$ZIP_OUT" ]; then
  case "$ZIP_OUT" in
    /*) ZIP_ABS="$ZIP_OUT" ;;
    *) ZIP_ABS="$ROOT/$ZIP_OUT" ;;
  esac
  rm -f "$ZIP_ABS"
  (
    cd "$INT"
    zip -rq "$ZIP_ABS" . \
      -x "*/__pycache__/*" "__pycache__/*" "*.pyc" ".DS_Store" "*/.DS_Store"
  )
  echo "Packaged HACS release zip -> $ZIP_ABS"
fi
