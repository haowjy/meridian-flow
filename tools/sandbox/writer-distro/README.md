# Lean Writer Distro

Container image for Flow's writer `bash` sandboxes (Ubuntu 26.04, `linux/amd64` and `linux/arm64`).

`version.json` owns the image repository and tag (`ghcr.io/haowjy/meridian-writer-distro:<version>`),
while `../sandbox-resources.json` owns the default sandbox `cpu` and `memoryMiB` (so changing
resources does not force an image rebuild). On pushes to `main`, `.github/workflows/deploy.yml`
builds and publishes any missing tag before preparing the Fly Sprites golden checkpoint;
`.github/workflows/writer-distro-image.yml` checks tag immutability on PRs and allows manual
builds from `main`. Both the server and `tools/sandbox/prepare-fly-image.mjs` read both files.

## Build locally

```bash
version="$(jq -r .version tools/sandbox/writer-distro/version.json)"
docker build -t "ghcr.io/haowjy/meridian-writer-distro:${version}" tools/sandbox/writer-distro
```

## Preinstalled tools

- **Python** (Ubuntu 26.04 `python3` 3.14 via `uv` venv at `/opt/py`, first on `PATH`, `VIRTUAL_ENV=/opt/py`; no `python3-pip`): `beautifulsoup4`, `brotli`, `ebooklib`, `fonttools` (`pyftsubset`), `mammoth`, `mutagen`, `pandas`, `pillow`, `piper-tts`, `pronouncing`, `pypdf`, `python-docx`, `pyyaml`, `rapidfuzz`, `textstat`. Install additional packages with `uv pip install` or `uv run --with`.
- **Text-to-speech**: `piper` with `en_US-lessac-medium` baked under `/opt/piper-voices` (`PIPER_VOICE=/opt/piper-voices/en_US-lessac-medium.onnx`). For higher-quality slower speech, use `uv run --with kokoro-onnx` (~115 MB model download).
- **Pinned upstream releases** (checksum-verified `Dockerfile` `ARG`s): `node` 26.15.1 (LTS), `pandoc` 3.15, `uv` 0.13.17, `typst` 0.15.1, `harper-cli` 3.4.0, `epubcheck` 5.4.0 (with `default-jre-headless`).
- **Publishing, typesetting & media (Ubuntu 26.04)**: `ghostscript` (`gs`), `icc-profiles-free`, `qpdf`, `poppler-utils` (`pdftoppm`, `pdffonts`, `pdftotext`, `pdfinfo`, `pdfunite`), `librsvg2-bin` (`rsvg-convert`), ImageMagick 7 (`magick`), `ffmpeg`/`ffprobe`, `graphviz` (`dot`).
- **Typefaces**: `fonts-ebgaramond` (+ `-extra`), `fonts-linuxlibertine`, `fonts-vollkorn`, `fonts-liberation2`, `fonts-inter`, `fonts-jetbrains-mono`, `fonts-noto-cjk`, `fonts-noto-color-emoji`.
- **Proofreading & lexical**: `hunspell` (`en_US`, `en_GB`, `en_CA`, `en_AU`), `wamerican-large`, `wbritish-large`, `wordnet` (`wn`), `mythes-en-us`.
- **Utilities**: `file`, `sqlite3`, `ripgrep` (`rg`), `jq`, `zip`/`unzip`, `git`, `curl`.

`NO_COLOR=1` is set image-wide: command output goes to a model, and `harper-cli` otherwise colours every character.
