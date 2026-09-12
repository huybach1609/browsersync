#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=$(cat "$ROOT_DIR/VERSION" 2>/dev/null || echo "0.0.1")

echo "==========================================="
echo " Packaging BrowserSync v$VERSION"
echo "==========================================="

# 1. Package Frontend Extension
echo "==> 1. Packaging Chrome Extension (WXT Zip)..."
cd "$ROOT_DIR/browsersync.extension"
bun run build
bun run zip
echo "  [✓] Extension zip ready in browsersync.extension/.output/"

# 2. Package Backend .NET WebAPI
echo "==> 2. Publishing Backend .NET 8..."
cd "$ROOT_DIR/browsersync.backend"
dotnet publish -c Release -o "$ROOT_DIR/dist/backend" --nologo

echo ""
echo "==========================================="
echo " Packaging Complete!"
echo " - Extension Zip: browsersync.extension/.output/browsersync-$VERSION.zip (or similar)"
echo " - Backend Binaries: dist/backend/"
echo "==========================================="
