#!/usr/bin/env bash
# Installs apt packages, retrying when an Ubuntu mirror cannot be reached.
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: $0 <package>..." >&2; exit 2; }
for package in "$@"; do
	case "$package" in
	-*) echo "not a package name: $package" >&2; exit 2 ;;
	esac
done

install_packages() {
	apt-get update -o Acquire::Retries=3 && apt-get install -y -o Acquire::Retries=3 "$@"
}

attempt=1
for delay in 10 30; do
	install_packages "$@" && exit 0
	echo "apt-get failed on attempt $attempt of 3; retrying in ${delay}s" >&2
	sleep "$delay"
	attempt=$((attempt + 1))
done
install_packages "$@" && exit 0
echo "apt-get failed 3 times; the Ubuntu package mirrors may be unreachable." >&2
exit 1
