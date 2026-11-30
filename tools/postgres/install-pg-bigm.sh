#!/usr/bin/env bash
# Builds and installs the pinned pg_bigm against the Postgres on PATH (pg_config).
# PGDG ships no pg_bigm package, so this compiles the tagged source. Needs
# build-essential, libicu-dev, curl and the server dev headers (postgresql-server-dev-N).
set -euo pipefail

PG_BIGM_TAG="v1.2-20261118"
PG_BIGM_SHA256="7bd01796351ade57f8faad1587be27cfaa0a5785f3d6cadc36631a4abaa0ec09"

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

curl -fsSL -o "$workdir/pg_bigm.tar.gz" "https://github.com/pgbigm/pg_bigm/archive/refs/tags/${PG_BIGM_TAG}.tar.gz"
echo "${PG_BIGM_SHA256}  $workdir/pg_bigm.tar.gz" | sha256sum -c -
tar xz -C "$workdir" -f "$workdir/pg_bigm.tar.gz"
cd "$workdir"/pg_bigm-*
# with_llvm=no skips the JIT bitcode, which needs clang that the CI runner does not install.
make USE_PGXS=1 with_llvm=no
make USE_PGXS=1 with_llvm=no install
