from __future__ import annotations

import math
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

from .constants import MAX_FLIPS_AT_05, MAX_MEAN_ABS_DRIFT


def pooled(c_tok: np.ndarray, rho: float) -> float:
    k = max(1, math.ceil(len(c_tok) * rho))
    return float(np.sort(c_tok)[::-1][:k].mean())


def verify_onnx(model_path: Path, ref: dict) -> dict:
    t0 = time.time()
    so = ort.SessionOptions()
    sess = ort.InferenceSession(str(model_path), so, providers=["CPUExecutionProvider"])
    load_s = time.time() - t0

    rows = []
    latencies_ms = []
    for kind in ("human", "ai"):
        for r in ref[kind]:
            ids = np.array([[ref["cls_id"], *r["ids"], ref["sep_id"]]], dtype=np.int64)
            t1 = time.time()
            c_tok = sess.run(
                ["c_tok"], {"input_ids": ids, "attention_mask": np.ones_like(ids)}
            )[0]
            latencies_ms.append((time.time() - t1) * 1000.0)
            score = pooled(c_tok[0, 1:-1], ref["rho"])
            p_ai = 1.0 / (1.0 + math.exp(-score))
            rows.append(
                {
                    "kind": kind,
                    "ref": r["score"],
                    "score": score,
                    "d": score - r["score"],
                    "dp": p_ai - r["p_ai"],
                    "flip": (p_ai >= 0.5) != (r["p_ai"] >= 0.5),
                }
            )

    abs_d = np.abs([row["d"] for row in rows])
    abs_dp = np.abs([row["dp"] for row in rows])
    flips = sum(1 for row in rows if row["flip"])
    mean_abs_d = float(abs_d.mean())
    max_abs_d = float(abs_d.max())
    max_abs_dp = float(abs_dp.max())

    summary = {
        "paragraphs": len(rows),
        "loadSeconds": round(load_s, 2),
        "meanAbsDrift": round(mean_abs_d, 6),
        "maxAbsDrift": round(max_abs_d, 6),
        "maxAbsProbDrift": round(max_abs_dp, 6),
        "flipsAt05": flips,
        "ortCpuMedianMs": round(float(np.median(latencies_ms[1:])), 1),
    }

    print(
        f"[verify] n={len(rows)} flips={flips} mean_abs_d={mean_abs_d:.6f} "
        f"max_abs_d={max_abs_d:.6f} max_abs_dp={max_abs_dp:.6f} "
        f"median_ms={summary['ortCpuMedianMs']}",
        flush=True,
    )

    if flips > MAX_FLIPS_AT_05:
        raise RuntimeError(
            f"Verification failed: {flips} verdict flips at p=0.5 (max allowed {MAX_FLIPS_AT_05})"
        )
    if mean_abs_d > MAX_MEAN_ABS_DRIFT:
        raise RuntimeError(
            f"Verification failed: mean_abs_drift={mean_abs_d:.6f} exceeds {MAX_MEAN_ABS_DRIFT}"
        )

    return {"summary": summary, "rows": rows}
