FROM ubuntu:26.04

ARG NODE_VERSION=26.15.1
ARG NODE_SHA256_AMD64=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae
ARG NODE_SHA256_ARM64=47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420

ARG PANDOC_VERSION=3.15
ARG PANDOC_SHA256_AMD64=b1b952cf00581713d9141f571b1855bc40fc766061ea97e51bba6f48efa0ddac
ARG PANDOC_SHA256_ARM64=715e5137b7594c243c4f5462ebae6d62d9d3f5bfa826f4ae833ade5e40a07052

ARG UV_VERSION=0.13.17
ARG UV_SHA256_AMD64=aed32e5d7f83da8d91dc5cd266791282eb2c4d0393ae825d26786d1cf72ac55c
ARG UV_SHA256_ARM64=2eefc2d3869caf3d37b709ac7c06b5edf41fedae286a0c0d98f62ee20f8980b4

ARG TYPST_VERSION=0.15.1
ARG TYPST_SHA256_AMD64=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c
ARG TYPST_SHA256_ARM64=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee

ARG HARPER_VERSION=3.4.0
ARG HARPER_SHA256_AMD64=efb4c3c532fd974bd7332f148eea0dabd7ff2239b7bfc9d6d65d20740cfbb605
ARG HARPER_SHA256_ARM64=a9737811534bcc8630b6817db1703e69d86ed1801e853f30e7621d7f179ca4fc

ARG EPUBCHECK_VERSION=5.4.0
ARG EPUBCHECK_SHA256=33350c61038e71dfb3d45a76aed04bf5481e6d5500cb780f6e98db8bbd15a28c

ARG PIPER_VOICE_NAME=en_US-lessac-medium
ARG PIPER_VOICE_ONNX_SHA256=5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f
ARG PIPER_VOICE_JSON_SHA256=efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      default-jre-headless \
      ffmpeg \
      file \
      fonts-ebgaramond \
      fonts-ebgaramond-extra \
      fonts-inter \
      fonts-jetbrains-mono \
      fonts-liberation2 \
      fonts-linuxlibertine \
      fonts-noto-cjk \
      fonts-noto-color-emoji \
      fonts-vollkorn \
      ghostscript \
      git \
      graphviz \
      hunspell \
      hunspell-en-au \
      hunspell-en-ca \
      hunspell-en-gb \
      hunspell-en-us \
      icc-profiles-free \
      imagemagick \
      jq \
      librsvg2-bin \
      mythes-en-us \
      poppler-utils \
      python3 \
      qpdf \
      ripgrep \
      sqlite3 \
      unzip \
      wamerican-large \
      wbritish-large \
      wordnet \
      xz-utils \
      zip \
    && rm -rf /var/lib/apt/lists/*

RUN set -euo pipefail; \
    deb_arch="$(dpkg --print-architecture)"; \
    case "$deb_arch" in \
      amd64) \
        node_arch="x64"; gnu_arch="x86_64"; \
        node_sha="$NODE_SHA256_AMD64"; pandoc_sha="$PANDOC_SHA256_AMD64"; \
        uv_sha="$UV_SHA256_AMD64"; typst_sha="$TYPST_SHA256_AMD64"; \
        harper_sha="$HARPER_SHA256_AMD64" ;; \
      arm64) \
        node_arch="arm64"; gnu_arch="aarch64"; \
        node_sha="$NODE_SHA256_ARM64"; pandoc_sha="$PANDOC_SHA256_ARM64"; \
        uv_sha="$UV_SHA256_ARM64"; typst_sha="$TYPST_SHA256_ARM64"; \
        harper_sha="$HARPER_SHA256_ARM64" ;; \
      *) echo "Unsupported architecture: $deb_arch" >&2; exit 1 ;; \
    esac; \
    tmpdir="$(mktemp -d)"; \
    trap 'rm -rf "$tmpdir"' EXIT; \
    \
    extract() { python3 -c 'import sys, tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2], filter="tar")' "$1" "$2"; }; \
    \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
      -o "$tmpdir/node.tar.xz"; \
    echo "${node_sha}  $tmpdir/node.tar.xz" | sha256sum -c -; \
    extract "$tmpdir/node.tar.xz" "$tmpdir/node"; \
    cp -a "$tmpdir/node/node-v${NODE_VERSION}-linux-${node_arch}/bin/." /usr/local/bin/; \
    cp -a "$tmpdir/node/node-v${NODE_VERSION}-linux-${node_arch}/lib/." /usr/local/lib/; \
    cp -a "$tmpdir/node/node-v${NODE_VERSION}-linux-${node_arch}/include/." /usr/local/include/; \
    cp -a "$tmpdir/node/node-v${NODE_VERSION}-linux-${node_arch}/share/." /usr/local/share/; \
    \
    curl -fsSL "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-${deb_arch}.tar.gz" \
      -o "$tmpdir/pandoc.tar.gz"; \
    echo "${pandoc_sha}  $tmpdir/pandoc.tar.gz" | sha256sum -c -; \
    extract "$tmpdir/pandoc.tar.gz" "$tmpdir"; \
    install -m 0755 "$tmpdir/pandoc-${PANDOC_VERSION}/bin/pandoc" /usr/local/bin/pandoc; \
    \
    curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${gnu_arch}-unknown-linux-gnu.tar.gz" \
      -o "$tmpdir/uv.tar.gz"; \
    echo "${uv_sha}  $tmpdir/uv.tar.gz" | sha256sum -c -; \
    extract "$tmpdir/uv.tar.gz" "$tmpdir"; \
    install -m 0755 "$tmpdir/uv-${gnu_arch}-unknown-linux-gnu/uv" /usr/local/bin/uv; \
    install -m 0755 "$tmpdir/uv-${gnu_arch}-unknown-linux-gnu/uvx" /usr/local/bin/uvx; \
    \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${gnu_arch}-unknown-linux-musl.tar.xz" \
      -o "$tmpdir/typst.tar.xz"; \
    echo "${typst_sha}  $tmpdir/typst.tar.xz" | sha256sum -c -; \
    extract "$tmpdir/typst.tar.xz" "$tmpdir"; \
    install -m 0755 "$tmpdir/typst-${gnu_arch}-unknown-linux-musl/typst" /usr/local/bin/typst; \
    \
    curl -fsSL "https://github.com/Automattic/harper/releases/download/v${HARPER_VERSION}/harper-cli-${gnu_arch}-unknown-linux-musl.tar.gz" \
      -o "$tmpdir/harper.tar.gz"; \
    echo "${harper_sha}  $tmpdir/harper.tar.gz" | sha256sum -c -; \
    extract "$tmpdir/harper.tar.gz" "$tmpdir/harper"; \
    install -m 0755 "$tmpdir/harper/harper-cli" /usr/local/bin/harper-cli; \
    \
    curl -fsSL "https://github.com/w3c/epubcheck/releases/download/v${EPUBCHECK_VERSION}/epubcheck-${EPUBCHECK_VERSION}.zip" \
      -o "$tmpdir/epubcheck.zip"; \
    echo "${EPUBCHECK_SHA256}  $tmpdir/epubcheck.zip" | sha256sum -c -; \
    unzip -q "$tmpdir/epubcheck.zip" -d "$tmpdir"; \
    rm -rf /opt/epubcheck; \
    mv "$tmpdir/epubcheck-${EPUBCHECK_VERSION}" /opt/epubcheck; \
    printf '#!/bin/sh\nexec java -jar /opt/epubcheck/epubcheck.jar "$@"\n' > /usr/local/bin/epubcheck; \
    chmod 0755 /usr/local/bin/epubcheck

ENV VIRTUAL_ENV=/opt/py
ENV PATH="/opt/py/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin"
ENV PIPER_VOICE="/opt/piper-voices/${PIPER_VOICE_NAME}.onnx"
# Command output is read by a model, not a terminal: harper-cli otherwise wraps every character in ANSI codes.
ENV NO_COLOR=1

RUN uv venv --python /usr/bin/python3 /opt/py \
    && UV_CACHE_DIR=/tmp/uv-cache uv pip install --python /opt/py/bin/python \
      beautifulsoup4 \
      brotli \
      ebooklib \
      fonttools \
      mammoth \
      mutagen \
      pandas \
      pillow \
      piper-tts \
      pronouncing \
      pypdf \
      python-docx \
      pyyaml \
      rapidfuzz \
      textstat \
    && rm -rf /tmp/uv-cache

RUN set -euo pipefail; \
    mkdir -p /opt/piper-voices; \
    base="https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium"; \
    curl -fsSL "${base}/${PIPER_VOICE_NAME}.onnx" -o "/opt/piper-voices/${PIPER_VOICE_NAME}.onnx"; \
    echo "${PIPER_VOICE_ONNX_SHA256}  /opt/piper-voices/${PIPER_VOICE_NAME}.onnx" | sha256sum -c -; \
    curl -fsSL "${base}/${PIPER_VOICE_NAME}.onnx.json" -o "/opt/piper-voices/${PIPER_VOICE_NAME}.onnx.json"; \
    echo "${PIPER_VOICE_JSON_SHA256}  /opt/piper-voices/${PIPER_VOICE_NAME}.onnx.json" | sha256sum -c -

COPY version.json /tmp/version.json
RUN mkdir -p /usr/local/share \
    && jq -er .version /tmp/version.json > /usr/local/share/meridian-writer-distro.version \
    && rm -f /tmp/version.json

RUN mkdir -p /workspaces
WORKDIR /workspaces
