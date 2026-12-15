from __future__ import annotations

import json
import time
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType

import torch
from huggingface_hub import snapshot_download

from .constants import CALIBRATION_CLIP, MELD_REPO_ID, MELD_REVISION


def download_snapshot() -> Path:
    path = snapshot_download(repo_id=MELD_REPO_ID, revision=MELD_REVISION)
    return Path(path)


def load_meld_module(snap_dir: Path) -> ModuleType:
    spec = spec_from_file_location("meld_ref", snap_dir / "meld.py")
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load meld.py from {snap_dir}")
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class MeldHead(torch.nn.Module):
    """MELD backbone + style projection/prototype head without @no_grad for ONNX tracing."""

    def __init__(self, meld: torch.nn.Module) -> None:
        super().__init__()
        self.m = meld

    def forward(
        self, input_ids: torch.Tensor, attention_mask: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        m = self.m
        h = m.backbone(
            input_ids=input_ids, attention_mask=attention_mask
        ).last_hidden_state.float()
        u = m.style_ln(m.style_proj(h))
        tau = m.log_tau.clamp(-4.0, 4.0).exp()
        logit_h = -tau * m._sqdist(u, m.human_anchors)
        logit_g = -tau * m._sqdist(u, m.family_protos) + m.family_bias.view(1, 1, -1)
        human = logit_h.max(dim=-1, keepdim=True).values  # null_reduction == "max"
        s_tok = (logit_g - human).clamp(-float(CALIBRATION_CLIP), float(CALIBRATION_CLIP))
        tau_agg = m.cfg["tau_agg"]
        c_tok = tau_agg * torch.logsumexp(s_tok / tau_agg, dim=-1)
        o_tok = -tau * m._sqdist(u, m.op_protos) + m.op_bias.view(1, 1, -1)
        return c_tok, s_tok, o_tok


def compute_reference(snap_dir: Path, data_dir: Path, out_path: Path) -> dict:
    mod = load_meld_module(snap_dir)
    t0 = time.time()
    scorer = mod.Scorer(str(snap_dir), device="cpu")
    print(f"[ref] loaded PyTorch model in {time.time() - t0:.1f}s", flush=True)

    out: dict = {}
    for name in ("human", "ai"):
        texts = json.loads((data_dir / f"{name}.json").read_text(encoding="utf-8"))
        rows = []
        for text in texts:
            canon = mod.canonicalize(text)
            ids = scorer.tok(canon, add_special_tokens=False)["input_ids"]
            r = scorer.score(text, batch_size=1)
            rows.append(
                {
                    "text": text,
                    "canon": canon,
                    "ids": ids,
                    "score": r["score"],
                    "p_ai": r["p_ai"],
                    "flagged": r["flagged"],
                    "n_tokens": r["n_tokens"],
                }
            )
        out[name] = rows
        print(f"[ref] scored {len(rows)} {name} paragraphs", flush=True)

    out["threshold"] = scorer.threshold
    out["cls_id"] = scorer.cls_id
    out["sep_id"] = scorer.sep_id
    out["pad_id"] = scorer.pad_id
    out["rho"] = scorer.rho

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    return out


def export_fp32(snap_dir: Path, out_dir: Path) -> None:
    mod = load_meld_module(snap_dir)
    meld = mod.Meld(str(snap_dir))
    head = MeldHead(meld).eval()

    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.iterdir():
        f.unlink()

    ids = torch.tensor(
        [[50281] + [1000 + i for i in range(200)] + [50282]], dtype=torch.long
    )
    att = torch.ones_like(ids)

    t0 = time.time()
    with torch.no_grad():
        torch.onnx.export(
            head,
            (ids, att),
            str(out_dir / "model.onnx"),
            input_names=["input_ids", "attention_mask"],
            output_names=["c_tok", "s_tok", "o_tok"],
            dynamic_axes={
                "input_ids": {0: "batch", 1: "seq"},
                "attention_mask": {0: "batch", 1: "seq"},
                "c_tok": {0: "batch", 1: "seq"},
                "s_tok": {0: "batch", 1: "seq"},
                "o_tok": {0: "batch", 1: "seq"},
            },
            opset_version=18,
            dynamo=False,
            external_data=True,
        )
    print(f"[export] fp32 ONNX exported in {time.time() - t0:.1f}s", flush=True)
