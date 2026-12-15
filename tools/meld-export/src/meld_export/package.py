from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

from .constants import (
    BACKBONE_REPO_ID,
    CALIBRATION_CLIP,
    MELD_REPO_ID,
    MELD_REVISION,
    MODEL_VERSION,
    SHIPPED_FILES,
)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def stage_dist(q4f16_dir: Path, snap_dir: Path, dist_dir: Path) -> None:
    dist_dir.mkdir(parents=True, exist_ok=True)
    for f in dist_dir.iterdir():
        f.unlink()

    shutil.copy2(q4f16_dir / "model.onnx", dist_dir / "model.onnx")
    shutil.copy2(q4f16_dir / "model.onnx_data", dist_dir / "model.onnx_data")
    shutil.copy2(snap_dir / "tokenizer.json", dist_dir / "tokenizer.json")
    shutil.copy2(snap_dir / "tokenizer_config.json", dist_dir / "tokenizer_config.json")


def write_manifest(snap_dir: Path, dist_dir: Path, eval_summary: dict) -> Path:
    meld_cfg = json.loads((snap_dir / "meld_config.json").read_text(encoding="utf-8"))
    tok_cfg = json.loads((snap_dir / "tokenizer_config.json").read_text(encoding="utf-8"))
    cfg = json.loads((snap_dir / "config.json").read_text(encoding="utf-8"))

    rho = float(meld_cfg["rho"])
    score_offset_exact = float(meld_cfg["score_offsets"]["overall"]["fpr_0.01"])

    files = {}
    for name in SHIPPED_FILES:
        path = dist_dir / name
        files[name] = {
            "sizeBytes": path.stat().st_size,
            "sha256": _sha256_file(path),
        }

    manifest = {
        "modelVersion": MODEL_VERSION,
        "source": {
            "repoId": MELD_REPO_ID,
            "revision": MELD_REVISION,
            "backbone": BACKBONE_REPO_ID,
        },
        "calibration": {
            "rho": rho,
            "clip": CALIBRATION_CLIP,
            "scoreOffset": round(score_offset_exact, 3),
            "scoreOffsetExact": score_offset_exact,
        },
        "specialTokens": {
            "clsId": int(cfg["cls_token_id"]),
            "sepId": int(cfg["sep_token_id"]),
            "padId": int(cfg["pad_token_id"]),
            "eosToken": tok_cfg.get("eos_token"),
        },
        "verification": eval_summary,
        "files": files,
    }

    manifest_path = dist_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[package] wrote {manifest_path}", flush=True)
    return manifest_path
