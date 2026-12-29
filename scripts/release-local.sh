#!/usr/bin/env bash
# Releases claude-term from this Mac, as the Release workflow does: the checks, the
# next version from the conventional commits on origin/main, a signed and notarized
# Mac build, and a published GitHub release.
#
#   scripts/release-local.sh               release origin/main
#   scripts/release-local.sh --dry-run     only say which version it would be
#   scripts/release-local.sh --build-only  build HEAD into dist/release, publish nothing
#
# Needs the Developer ID Application certificate in the keychain, `gh` with write
# access, and notarization credentials, stored once with:
#   xcrun notarytool store-credentials claudia-notary --apple-id <you> --team-id A42SG7SSPP
set -euo pipefail

PROFILE="${APPLE_KEYCHAIN_PROFILE:-claudia-notary}"
dry=false
publish=true
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=true ;;
    --build-only) publish=false ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

repo=$(git rev-parse --show-toplevel)
cd "$repo"
git fetch -q origin main
# fails as a whole over one local tag that differs
git fetch -q --tags origin 2>/dev/null || true
sha=$(git rev-parse "$($publish && echo origin/main || echo HEAD)")
last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' "$sha")

# feat → minor, fix → patch, a breaking change → major; nothing else → no release
log=$(git log "$last..$sha" --no-merges --format='%s%n%b')
IFS=. read -r major minor patch <<<"${last#v}"
if grep -qE '^[a-z]+(\([^)]*\))?!:|^BREAKING CHANGE' <<<"$log"; then
  version="$((major + 1)).0.0"
elif grep -qE '^feat(\([^)]*\))?:' <<<"$log"; then
  version="$major.$((minor + 1)).0"
elif grep -qE '^fix(\([^)]*\))?:' <<<"$log"; then
  version="$major.$minor.$((patch + 1))"
else
  echo "Nothing to release: no feat or fix commits since $last."
  exit 0
fi
tag="v$version"
echo "claude-term $tag (after $last) from ${sha:0:7}."
$dry && exit 0

if ! xcrun notarytool history --keychain-profile "$PROFILE" >/dev/null 2>&1; then
  echo "No notarization credentials in keychain profile '$PROFILE' (see the top of this script)." >&2
  exit 1
fi
if $publish && [ "$(gh release view "$tag" --json isDraft -q .isDraft 2>/dev/null)" = false ]; then
  echo "$tag is already published." >&2
  exit 1
fi

# a clean checkout of exactly that commit, whatever state this one is in
work=$(mktemp -d)
cleanup() {
  cd "$repo"
  git -C "$repo" worktree remove --force "$work" >/dev/null 2>&1 || true
}
trap cleanup EXIT
git worktree add -q --detach "$work" "$sha"
cd "$work"

npm ci --no-audit --no-fund
# skipped by an ignore-scripts=true in ~/.npmrc, and no terminal starts without it
npm run postinstall
# it installs itself on first use, which parallel tests do all at once
npx --no install-electron
npx eslint --max-warnings 0 .
npx prettier --check .
npx vitest run
npm run build

APPLE_KEYCHAIN_PROFILE="$PROFILE" npx electron-builder --mac --publish never \
  "-c.extraMetadata.version=$version" -c.mac.notarize=true
codesign --verify --deep --strict dist/mac-arm64/claude-term.app
xcrun stapler validate -q dist/mac-arm64/claude-term.app
ELECTRON_RUN_AS_NODE=1 dist/mac-arm64/claude-term.app/Contents/MacOS/claude-term \
  scripts/check-terminal.mjs dist/mac-arm64/claude-term.app

files=(
  "claude-term-$version.dmg" "claude-term-$version.dmg.blockmap"
  "claude-term-$version-arm64-mac.zip" "claude-term-$version-arm64-mac.zip.blockmap"
  latest-mac.yml
)
out="$repo/dist/release"
rm -rf "$out"
mkdir -p "$out"
for f in "${files[@]}"; do
  [ -s "dist/$f" ] || { echo "missing $f" >&2; exit 1; }
  cp "dist/$f" "$out/"
done
if ! $publish; then
  echo "Built $tag in $out; nothing published."
  exit 0
fi

# publishing the draft makes the tag, so a failed upload leaves none behind
if gh release view "$tag" >/dev/null 2>&1; then
  gh release edit "$tag" --target "$sha" >/dev/null
else
  gh release create "$tag" --draft --title "$tag" --target "$sha" --notes '' >/dev/null
fi
(cd "$out" && gh release upload "$tag" --clobber "${files[@]}")
gh release edit "$tag" --draft=false --latest >/dev/null
git -C "$repo" fetch -q --tags origin 2>/dev/null || true
echo "Released claude-term $tag."
