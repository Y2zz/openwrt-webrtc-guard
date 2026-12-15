#!/bin/sh
# Shared helpers for webrtc-guard (sourced, not executed).

WG_PKG_NAME="luci-app-webrtc-guard"

wg_pkg_is_apk() {
	[ -d /lib/apk/db ]
}

wg_installed_version() {
	local line
	if wg_pkg_is_apk; then
		apk list -I "$WG_PKG_NAME" 2>/dev/null |
			sed -n "s/^${WG_PKG_NAME}-\([^ ]*\).*/\1/p" |
			head -n1
	else
		line="$(opkg list-installed "$WG_PKG_NAME" 2>/dev/null | head -n 1)"
		printf '%s' "${line##* - }"
	fi
}

# BusyBox flock has no -w. Prefer util-linux timeout when available.
# Usage: wg_flock_fd TIMEOUT FD
wg_flock_fd() {
	_wg_timeout=$1
	_wg_fd=$2
	if flock -w 0 /dev/null true >/dev/null 2>&1; then
		flock -w "$_wg_timeout" "$_wg_fd"
	else
		flock -x "$_wg_fd"
	fi
}
