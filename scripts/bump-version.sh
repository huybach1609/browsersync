#!/usr/bin/env bash
set -e

NEW_VER="$1"

if [ -z "$NEW_VER" ]; then
  CURRENT_VER=$(cat "$(dirname "$0")/../VERSION" 2>/dev/null || echo "0.0.1")
  echo "Usage: $0 <new_version> [--build]"
  echo "Current version is: $CURRENT_VER"
  echo "Example: $0 0.0.2"
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Bumping version to $NEW_VER across BrowserSync..."

# 1. Update root VERSION
echo "$NEW_VER" > "$ROOT_DIR/VERSION"
echo "  [✓] Updated VERSION -> $NEW_VER"

# 2. Update Extension package.json
EXT_PKG="$ROOT_DIR/browsersync.extension/package.json"
if [ -f "$EXT_PKG" ]; then
  sed -i -E "s/\"version\": \"[^\"]+\"/\"version\": \"$NEW_VER\"/" "$EXT_PKG"
  echo "  [✓] Updated browsersync.extension/package.json -> $NEW_VER"
fi

# 3. Update Backend csproj
BACKEND_CSPROJ="$ROOT_DIR/browsersync.backend/BrowserSync.Backend.csproj"
if [ -f "$BACKEND_CSPROJ" ]; then
  sed -i -E "s/<Version>[^<]+<\/Version>/<Version>$NEW_VER<\/Version>/" "$BACKEND_CSPROJ"
  sed -i -E "s/<AssemblyVersion>[^<]+<\/AssemblyVersion>/<AssemblyVersion>$NEW_VER<\/AssemblyVersion>/" "$BACKEND_CSPROJ"
  sed -i -E "s/<FileVersion>[^<]+<\/FileVersion>/<FileVersion>$NEW_VER<\/FileVersion>/" "$BACKEND_CSPROJ"
  echo "  [✓] Updated browsersync.backend/BrowserSync.Backend.csproj -> $NEW_VER"
fi

# Optional rebuild
if [ "$2" = "--build" ]; then
  echo "==> Rebuilding extension with new version..."
  cd "$ROOT_DIR/browsersync.extension"
  bun run build
fi

echo ""
echo "All components successfully synchronized to version v$NEW_VER!"
