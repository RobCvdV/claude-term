#!/usr/bin/env bash
# Releases claude-term from this Mac, as the Release workflow does: the checks, the
# next version from the conventional commits on origin/main, a signed and notarized
# Mac build, the Windows and Linux builds, and one published GitHub release.
#
#   scripts/release-local.sh               release origin/main
#   scripts/release-local.sh --dry-run     only say which version it would be
#   scripts/release-local.sh --build-only  build HEAD into dist/release, publish nothing
#
# Needs the Developer ID Application certificate in the keychain, Docker (Linux), Wine
# (Windows), `gh` with write access, and notarization credentials, stored once with:
#   xcrun notarytool store-credentials claudia-notary --apple-id <you> --team-id A42SG7SSPP
set -euo pipefail

PROFILE="${APPLE_KEYCHAIN_PROFILE:-claudia-notary}"
LINUX_IMAGE=ghcr.io/electron-userland/builder:24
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

started_docker=false
if ! docker info >/dev/null 2>&1; then
  docker desktop start >/dev/null
  started_docker=true
fi

# clean checkouts of exactly that commit, whatever state this one is in
work=$(mktemp -d)
linux=$(mktemp -d)
cleanup() {
  cd "$repo"
  git -C "$repo" worktree remove --force "$work" >/dev/null 2>&1 || true
  rm -rf "$linux"
  if $started_docker; then docker desktop stop >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
git worktree add -q --detach "$work" "$sha"
git archive "$sha" | tar -x -C "$linux"
cd "$work"

npm ci --no-audit --no-fund
# it installs itself on first use, which parallel tests do all at once
npx --no install-electron
npx eslint --max-warnings 0 .
npx prettier --check .
npx vitest run
npm run build

args=(--publish never "-c.extraMetadata.version=$version")

# node-pty has no Linux prebuild, so it is compiled there
cp -R out "$linux/out"
docker run --rm --platform linux/amd64 -v "$linux:/project" -w /project \
  -v claude-term-release-cache:/root/.cache -v claude-term-release-npm:/root/.npm \
  "$LINUX_IMAGE" /bin/bash -c \
  'npm ci --no-audit --no-fund && npx electron-builder --linux --x64 "$@"' _ "${args[@]}" \
  >"$linux/build.log" 2>&1 &
linux_build=$!

APPLE_KEYCHAIN_PROFILE="$PROFILE" npx electron-builder --mac "${args[@]}" -c.mac.notarize=true
codesign --verify --deep --strict dist/mac-arm64/claude-term.app
xcrun stapler validate -q dist/mac-arm64/claude-term.app

# built for this Mac; Windows takes node-pty's own prebuild
rm -rf node_modules/node-pty/build
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --win --x64 "${args[@]}"

wait "$linux_build" || { tail -40 "$linux/build.log" >&2; exit 1; }

files=(
  "claude-term-$version.dmg" "claude-term-$version.dmg.blockmap"
  "claude-term-$version-arm64-mac.zip" "claude-term-$version-arm64-mac.zip.blockmap"
  "claude-term-$version-setup.exe" "claude-term-$version-setup.exe.blockmap"
  "claude-term-$version.AppImage" "claude-term_${version}_amd64.deb"
  latest-mac.yml latest.yml latest-linux.yml
)
out="$repo/dist/release"
rm -rf "$out"
mkdir -p "$out"
for f in "${files[@]}"; do
  src="dist/$f"
  [ -s "$src" ] || src="$linux/dist/$f"
  [ -s "$src" ] || { echo "missing $f" >&2; exit 1; }
  cp "$src" "$out/"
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
