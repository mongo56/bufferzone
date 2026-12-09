#!/usr/bin/env bash
# Builds the FFmpeg program that the Mac app uses to convert E-AC3 sound (see local-audio.js).
# No ready-made LGPL build for Apple chips exists, so this builds a small one from the signed FFmpeg release:
# LGPL version 2.1 or later (no --enable-gpl, no --enable-version3), only macOS system libraries.
# Output: vendor/ffmpeg/darwin-arm64/{ffmpeg,LICENSE.txt,SOURCE.txt}; electron-builder copies it to Resources/ffmpeg.
# A second run does nothing while SOURCE.txt matches this script (the Mac workflow caches the folder).
set -euo pipefail

VERSION=9.1
URL="https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz"
SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
LICENSE_LINE="License: LGPL version 2.1 or later"
MIN_MACOS=12.0   # Electron 45 needs macOS 12

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo "build-ffmpeg-mac: needs macOS on an Apple chip (found $(uname -s) $(uname -m))" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/vendor/ffmpeg/darwin-arm64"

# The local converter copies the video and converts the sound to AAC in Matroska (local-audio.js).
# h264_videotoolbox, the eac3 encoder, lavfi, wrapped_avframe and pcm_s16le only make the test file of the Mac workflow.
CONFIGURE=(
  --disable-everything
  --disable-autodetect
  --enable-securetransport
  --enable-videotoolbox
  --enable-zlib
  --disable-doc
  --disable-ffplay
  --disable-ffprobe
  --disable-debug
  --disable-shared
  --enable-static
  --enable-demuxers
  --enable-parsers
  --enable-bsfs
  --enable-filters
  --enable-protocol=file,pipe,http,https,tcp,tls,crypto
  --enable-muxer=matroska,null
  --enable-decoder=ac3,eac3,aac,h264,hevc,wrapped_avframe,pcm_s16le
  --enable-encoder=aac,eac3,h264_videotoolbox
  --enable-indev=lavfi
  "--extra-cflags=-mmacosx-version-min=$MIN_MACOS"
  "--extra-ldflags=-mmacosx-version-min=$MIN_MACOS"
)

EXPECTED="FFmpeg $VERSION
Source: $URL
SHA-256: $SHA256
$LICENSE_LINE
Configure: ${CONFIGURE[*]}"

if [ -x "$OUT/ffmpeg" ] && [ -f "$OUT/SOURCE.txt" ] && [ "$(cat "$OUT/SOURCE.txt")" = "$EXPECTED" ]; then
  echo "build-ffmpeg-mac: FFmpeg $VERSION already built in vendor/ffmpeg/darwin-arm64"
  cat "$OUT/SOURCE.txt"
  "$OUT/ffmpeg" -hide_banner -version | head -n 1
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "build-ffmpeg-mac: download $URL"
curl -fsSL --retry 3 -o "$WORK/ffmpeg.tar.xz" "$URL"
GOT="$(shasum -a 256 "$WORK/ffmpeg.tar.xz" | cut -d ' ' -f 1)"
if [ "$GOT" != "$SHA256" ]; then
  echo "build-ffmpeg-mac: SHA-256 mismatch: got $GOT, expected $SHA256" >&2
  exit 1
fi
tar -xJf "$WORK/ffmpeg.tar.xz" -C "$WORK"
SRC="$WORK/ffmpeg-$VERSION"

export MACOSX_DEPLOYMENT_TARGET="$MIN_MACOS"
cd "$SRC"
if ! ./configure "${CONFIGURE[@]}" > "$WORK/configure.txt" 2>&1; then
  cat "$WORK/configure.txt"
  echo "--- ffbuild/config.log (last 80 lines) ---"
  tail -n 80 ffbuild/config.log || true
  echo "build-ffmpeg-mac: configure failed" >&2
  exit 1
fi
cat "$WORK/configure.txt"
if ! grep -qx "$LICENSE_LINE" "$WORK/configure.txt"; then
  echo "build-ffmpeg-mac: configure did not print '$LICENSE_LINE'" >&2
  exit 1
fi

make -j"$(sysctl -n hw.ncpu)" > "$WORK/make.txt" 2>&1 || { tail -n 80 "$WORK/make.txt"; echo "build-ffmpeg-mac: make failed" >&2; exit 1; }
strip ffmpeg
codesign --force --sign - ffmpeg   # Apple chips run only signed code; strip can break the linker's signature

mkdir -p "$OUT"
cp ffmpeg "$OUT/ffmpeg"
cp COPYING.LGPLv2.1 "$OUT/LICENSE.txt"
printf '%s\n' "$EXPECTED" > "$OUT/SOURCE.txt"
echo "build-ffmpeg-mac: built vendor/ffmpeg/darwin-arm64/ffmpeg ($(du -h "$OUT/ffmpeg" | cut -f 1))"
"$OUT/ffmpeg" -hide_banner -version | head -n 1
