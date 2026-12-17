# Lean Writer Distro

Container image for Flow's writer `bash` sandboxes (Ubuntu 24.04, `linux/amd64` and `linux/arm64`).

`version.json` owns the image repository and tag (`ghcr.io/haowjy/meridian-writer-distro:<version>`).
The GitHub Actions workflow `.github/workflows/writer-distro-image.yml` builds and publishes that tag when it does not exist yet, and the server reads `version.json` for its default `SANDBOX_IMAGE`.

## Build locally

```bash
version="$(jq -r .version tools/sandbox/writer-distro/version.json)"
docker build -t "ghcr.io/haowjy/meridian-writer-distro:${version}" tools/sandbox/writer-distro
```

## Preinstalled tools

`python3` (`pip`, `venv`), `uv`, `node` (v22), `pandoc`, `typst`, `ffmpeg`/`ffprobe`, `imagemagick`, `graphviz` (`dot`), `ripgrep` (`rg`), `jq`, `zip`/`unzip`, `poppler-utils` (`pdftotext`, `pdfinfo`), `hunspell` + `en_US`, `espeak-ng`, `git`, `curl`.
