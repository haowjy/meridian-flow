from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from .constants import MODEL_VERSION
from .export import compute_reference, download_snapshot, export_fp32
from .package import stage_dist, write_manifest
from .quantize import consolidate, convert_fp16, quantize_q4f16
from .verify import verify_onnx


def _root_dir() -> Path:
    return Path(__file__).resolve().parents[2]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="meld-export",
        description="Build and verify the browser q4f16 ONNX bundle for odeveloper/meld.",
    )
    ap.add_argument(
        "--skip-ref",
        action="store_true",
        help="Use committed data/ref.json instead of recomputing PyTorch reference scores.",
    )
    ap.add_argument(
        "--update-ref",
        action="store_true",
        help="Write recomputed PyTorch reference scores back to data/ref.json.",
    )
    ap.add_argument(
        "--verify-only",
        action="store_true",
        help="Verify existing dist/v2-q4f16-r1/model.onnx against data/ref.json.",
    )
    args = ap.parse_args(argv)

    root = _root_dir()
    data_dir = root / "data"
    build_dir = root / ".build"
    dist_dir = root / "dist" / MODEL_VERSION
    ref_path = data_dir / "ref.json"

    t_start = time.time()

    if args.verify_only:
        ref = json.loads(ref_path.read_text(encoding="utf-8"))
        verify_onnx(dist_dir / "model.onnx", ref)
        return 0

    snap_dir = download_snapshot()
    print(f"[hf] snapshot: {snap_dir}", flush=True)

    if args.skip_ref:
        ref = json.loads(ref_path.read_text(encoding="utf-8"))
    else:
        target_ref = ref_path if args.update_ref else build_dir / "ref.json"
        ref = compute_reference(snap_dir, data_dir, target_ref)

    fp32_dir = build_dir / "fp32"
    fp32c_dir = build_dir / "fp32c"
    fp16_dir = build_dir / "fp16"
    q4f16_dir = build_dir / "q4f16"

    export_fp32(snap_dir, fp32_dir)
    consolidate(fp32_dir, fp32c_dir)
    convert_fp16(fp32c_dir, fp16_dir)
    quantize_q4f16(fp16_dir, q4f16_dir)

    stage_dist(q4f16_dir, snap_dir, dist_dir)
    eval_result = verify_onnx(dist_dir / "model.onnx", ref)
    (build_dir / "eval_q4f16.json").write_text(
        json.dumps(eval_result, indent=2) + "\n", encoding="utf-8"
    )
    write_manifest(snap_dir, dist_dir, eval_result["summary"])

    print(f"[done] {dist_dir} in {time.time() - t_start:.1f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
