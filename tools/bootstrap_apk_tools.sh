#!/bin/sh
# Build apk-tools 3.0.5 with mkpkg (OpenWrt 25 / APKv3).
set -eu

ROOT="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
PREFIX="${APK_PREFIX:-"$ROOT/.tools/apk-prefix"}"
SRC="${APK_SRC:-/tmp/apk-tools-src/apk-tools}"
COMMIT="${APK_COMMIT:-b5a31c0d865342ad80be10d68f1bb3d3ad9b0866}"
ARCHIVE_URL="https://github.com/alpinelinux/apk-tools/archive/${COMMIT}.tar.gz"

if [ -x "$PREFIX/bin/apk" ]; then
	if "$PREFIX/bin/apk" --version >/dev/null 2>&1; then
		printf '%s\n' "$PREFIX/bin/apk"
		exit 0
	fi
fi

if ! command -v meson >/dev/null 2>&1 || ! command -v ninja >/dev/null 2>&1; then
	if ! command -v apt-get >/dev/null 2>&1; then
		printf 'meson and ninja are required to build apk-tools\n' >&2
		exit 1
	fi
	if [ "$(id -u)" -eq 0 ]; then
		apt-get update
		apt-get install -y meson ninja-build pkg-config libssl-dev zlib1g-dev
	elif command -v sudo >/dev/null 2>&1; then
		sudo apt-get update
		sudo apt-get install -y meson ninja-build pkg-config libssl-dev zlib1g-dev
	else
		printf 'meson and ninja are required to build apk-tools\n' >&2
		exit 1
	fi
fi

if [ ! -f "$SRC/meson.build" ]; then
	rm -rf "$SRC"
	mkdir -p "$(dirname "$SRC")"
	work="$(mktemp -d)"
	archive="$work/apk-tools.tar.gz"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --retry 3 --retry-delay 2 -o "$archive" "$ARCHIVE_URL"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O "$archive" "$ARCHIVE_URL"
	else
		printf 'curl or wget is required to download apk-tools\n' >&2
		exit 1
	fi
	tar -xzf "$archive" -C "$work"
	extracted="$(find "$work" -mindepth 1 -maxdepth 1 -type d -name 'apk-tools-*' | head -n 1)"
	[ -n "$extracted" ] && [ -f "$extracted/meson.build" ]
	mv "$extracted" "$SRC"
	rm -rf "$work"
fi

meson setup "$SRC/build" "$SRC" \
	--prefix="$PREFIX" \
	-Dminimal=false \
	-Ddocs=disabled \
	-Dhelp=disabled \
	-Dlua=disabled \
	-Dpython=disabled \
	-Dtests=disabled \
	-Dzstd=disabled
meson compile -C "$SRC/build" -j"$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf 4)"
meson install -C "$SRC/build"
printf '%s\n' "$PREFIX/bin/apk"
