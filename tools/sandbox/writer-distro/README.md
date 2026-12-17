# Lean Writer Distro

Container image for Flow's writer `bash` sandboxes (Ubuntu 26.04, `linux/amd64` and `linux/arm64`).

`version.json` owns the image repository, tag (`ghcr.io/haowjy/meridian-writer-distro:<version>`),
and default sandbox resources (`cpu`, `memoryMiB`). The GitHub Actions workflow
`.github/workflows/writer-distro-image.yml` builds and publishes that tag on `main` when it does
not exist yet; both the server and `tools/sandbox/prepare-fly-image.mjs` read `version.json`.

## Build locally

```bash
version="$(jq -r .version tools/sandbox/writer-distro/version.json)"
docker build -t "ghcr.io/haowjy/meridian-writer-distro:${version}" tools/sandbox/writer-distro
```

## Preinstalled tools

- **Python** (Ubuntu 26.04 `python3` 3.14 via `uv` venv at `/opt/py`, first on `PATH`, `VIRTUAL_ENV=/opt/py`; no `python3-pip`): `mammoth`, `python-docx`, `ebooklib`, `pillow`, `mutagen`, `pandas`. Install additional packages with `uv pip install` or `uv run --with`.
- **Pinned upstream releases** (checksum-verified `Dockerfile` `ARG`s): `node` 26.15.1 (LTS), `pandoc` 3.15, `uv` 0.13.17, `typst` 0.15.1.
- **Ubuntu 26.04 packages**: `ffmpeg`/`ffprobe`, ImageMagick 7 (`magick`), `graphviz` (`dot`), `ripgrep` (`rg`), `jq`, `zip`/`unzip`, `poppler-utils` (`pdftotext`, `pdfinfo`), `hunspell` + `en_US`, `espeak-ng`, `git`, `curl`.
