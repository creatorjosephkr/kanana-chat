#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SIGN_IDENTITY="${APPLE_SIGNING_IDENTITY:-Developer ID Application: JOOWAN KIM (6G55J464M8)}"
NOTARY_PROFILE="${APPLE_NOTARY_PROFILE:-MacDamNotary}"
ENTITLEMENTS="src-tauri/Entitlements.plist"
VERSION="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
OUT_DIR="dist-release"

# Ensure rustup toolchain (with cross-compilation targets) takes precedence over Homebrew cargo/rustc
RUSTUP_BIN="$(dirname "$(rustup which cargo)")"
export PATH="${RUSTUP_BIN}:${PATH}"

mkdir -p "$OUT_DIR"

build_and_notarize() {
  local target="$1"
  local suffix="$2"

  echo "==> Building Tauri app for ${target} (v${VERSION})..."
  npx --yes @tauri-apps/cli@2 build --target "$target" --bundles app

  local app_path
  app_path="$(ls -d "src-tauri/target/${target}/release/bundle/macos/"*.app | head -n 1)"

  echo "==> Adding localized display name to ${app_path}..."
  for lang in ko en; do
    mkdir -p "${app_path}/Contents/Resources/${lang}.lproj"
    printf '"CFBundleDisplayName" = "카나나곰";\n"CFBundleName" = "카나나곰";\n' > "${app_path}/Contents/Resources/${lang}.lproj/InfoPlist.strings"
    plutil -convert binary1 "${app_path}/Contents/Resources/${lang}.lproj/InfoPlist.strings"
  done

  echo "==> Cleaning extended attributes and signing ${app_path}..."
  xattr -cr "$app_path"
  codesign --force --deep --options runtime --timestamp \
    --entitlements "$ENTITLEMENTS" \
    --sign "$SIGN_IDENTITY" \
    "$app_path"

  codesign --verify --deep --strict --verbose=2 "$app_path"

  local dmg_path="${OUT_DIR}/KananaGom-${VERSION}-${suffix}"
  rm -f "$dmg_path"

  echo "==> Creating DMG: ${dmg_path}..."
  dmgbuild \
    -s src-tauri/installer/dmgbuild_settings.py \
    -D app_path="$app_path" \
    -D background="src-tauri/installer/dmg-background.png" \
    -D icon="src-tauri/icons/icon.icns" \
    "카나나곰 (KananaGom)" \
    "$dmg_path"

  echo "==> Signing DMG: ${dmg_path}..."
  codesign --force --timestamp --sign "$SIGN_IDENTITY" "$dmg_path"
  codesign --verify --verbose=2 "$dmg_path"

  echo "==> Submitting ${dmg_path} for Apple notarization (profile: ${NOTARY_PROFILE})..."
  xcrun notarytool submit "$dmg_path" \
    --keychain-profile "$NOTARY_PROFILE" \
    --wait

  echo "==> Stapling notarization ticket to ${dmg_path}..."
  xcrun stapler staple "$dmg_path"
  xcrun stapler validate "$dmg_path"

  echo "==> Gatekeeper assessment for ${dmg_path}..."
  spctl --assess --type open --context context:primary-signature -v "$dmg_path"
}

build_and_notarize "aarch64-apple-darwin" "macOS-ARM.dmg"
build_and_notarize "x86_64-apple-darwin" "macOS-intel.dmg"

echo "==> Done! Signed & notarized DMGs:"
ls -lh "${OUT_DIR}/KananaGom-${VERSION}-macOS-"*.dmg
