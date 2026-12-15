export const WRITER_DISTRO_VERSION = "1";

// Bundled copy of tools/sandbox/writer-distro/install-writer-distro.sh so Nitro/Docker builds
// do not depend on repository layout at runtime. Verified in sync by unit tests.
export const WRITER_DISTRO_INSTALL_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (e.g. sudo $0)" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y --no-install-recommends \\
  ca-certificates \\
  curl \\
  xz-utils

curl -fsSL https://deb.nodesource.com/setup_22.x | bash -

apt-get install -y --no-install-recommends \\
  espeak-ng \\
  ffmpeg \\
  git \\
  graphviz \\
  hunspell \\
  hunspell-en-us \\
  imagemagick \\
  jq \\
  nodejs \\
  pandoc \\
  poppler-utils \\
  python3 \\
  python3-pip \\
  python3-venv \\
  ripgrep \\
  unzip \\
  zip

rm -rf /var/lib/apt/lists/*

curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 UV_INSTALL_DIR=/usr/local/bin sh

arch="$(uname -m)"
case "$arch" in
  x86_64|aarch64) ;;
  arm64) arch="aarch64" ;;
  *) echo "Unsupported architecture: $arch" >&2; exit 1 ;;
esac

tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

curl -fsSL "https://github.com/typst/typst/releases/latest/download/typst-\${arch}-unknown-linux-musl.tar.xz" \\
  -o "$tmpdir/typst.tar.xz"
tar -xJf "$tmpdir/typst.tar.xz" -C "$tmpdir"
typst_bin="$(find "$tmpdir" -maxdepth 2 -type f -name typst -print -quit)"
if [ -z "$typst_bin" ]; then
  echo "Failed to locate typst binary in release archive" >&2
  exit 1
fi
install -m 0755 "$typst_bin" /usr/local/bin/typst

mkdir -p /usr/local/share
printf '%s\\n' '1' > /usr/local/share/meridian-writer-distro.version
`;
