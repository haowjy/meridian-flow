# Lean Writer Distro

Provisioning script and local Docker image for Flow's writer sandbox (Ubuntu 24.04+, `arm64` and `amd64`).

## Build locally

```bash
docker build -t meridian-writer-distro:local tools/sandbox/writer-distro
```

## Bootstrap a Fly Sprite

Run the same script as root on an Ubuntu 24.04+ Sprite:

```bash
sudo bash tools/sandbox/writer-distro/install-writer-distro.sh
```

## Preinstalled vs on-demand

- **Preinstalled:** `python3` (`pip`, `venv`), `uv`, `node` (v22), `pandoc`, `typst`, `ffmpeg`/`ffprobe`, `imagemagick`, `graphviz` (`dot`), `ripgrep` (`rg`), `jq`, `zip`/`unzip`, `poppler-utils` (`pdftotext`, `pdfinfo`), `hunspell` + `en_US`, `espeak-ng`, `git`, `curl`.
- **On-demand (installed/cached to persistent disk on first use):** `piper-tts` + voices, `whisper.cpp` + models, Python packages (`mammoth`, `python-docx`, `ebooklib`, `pandas`, `pillow`, `mutagen`), EPUBCheck + JRE, `tesseract`. Excluded: Calibre GUI, TeX Live, Chromium, LanguageTool n-grams.
