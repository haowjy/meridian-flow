#!/usr/bin/env bash
# Installs pinned WAL-G and supercronic binaries with checksum verification.
# Needs curl and tar; supports amd64 and arm64.
set -euo pipefail

WALG_VERSION="v3.0.10"
WALG_SHA256_AMD64="03ead332e08282be8e57dc10762fd2c418ba6a38262f6e3d096252ef45339fd5"
WALG_SHA256_ARM64="b472c96cf4b34377bf45a7c2cc3bc7a60e8eef369c7e956786143bebd378ed0c"

SUPERCRONIC_VERSION="v0.2.52"
SUPERCRONIC_SHA1_AMD64="ceb24d8f00dd413eae87e7ff0b3b10d065acbf98"
SUPERCRONIC_SHA1_ARM64="142ec4bf0bbea1aef833ff03a2e720734d3e6d3f"

arch="$(dpkg --print-architecture)"
case "$arch" in
  amd64)
    walg_arch="amd64"
    walg_sha256="$WALG_SHA256_AMD64"
    supercronic_arch="amd64"
    supercronic_sha1="$SUPERCRONIC_SHA1_AMD64"
    ;;
  arm64)
    walg_arch="aarch64"
    walg_sha256="$WALG_SHA256_ARM64"
    supercronic_arch="arm64"
    supercronic_sha1="$SUPERCRONIC_SHA1_ARM64"
    ;;
  *)
    echo "Unsupported architecture: $arch" >&2
    exit 1
    ;;
esac

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

walg_name="wal-g-pg-24.04-${walg_arch}"
curl -fsSL -o "$workdir/${walg_name}.tar.gz" \
  "https://github.com/wal-g/wal-g/releases/download/${WALG_VERSION}/${walg_name}.tar.gz"
echo "${walg_sha256}  $workdir/${walg_name}.tar.gz" | sha256sum -c -
tar xz -C "$workdir" -f "$workdir/${walg_name}.tar.gz"
install -m 0755 "$workdir/${walg_name}" /usr/local/bin/wal-g

supercronic_name="supercronic-linux-${supercronic_arch}"
curl -fsSL -o "$workdir/${supercronic_name}" \
  "https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/${supercronic_name}"
echo "${supercronic_sha1}  $workdir/${supercronic_name}" | sha1sum -c -
install -m 0755 "$workdir/${supercronic_name}" /usr/local/bin/supercronic
