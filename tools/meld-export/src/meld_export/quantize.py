from __future__ import annotations

import time
from pathlib import Path

import onnx
from onnxconverter_common import float16
from onnxruntime.quantization.matmul_nbits_quantizer import (
    DefaultWeightOnlyQuantConfig,
    MatMulNBitsQuantizer,
)


def save_external(model: onnx.ModelProto, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.iterdir():
        f.unlink()
    onnx.save_model(
        model,
        str(out_dir / "model.onnx"),
        save_as_external_data=True,
        all_tensors_to_one_file=True,
        location="model.onnx_data",
        size_threshold=1024,
    )


def consolidate(src_dir: Path, dst_dir: Path) -> None:
    t0 = time.time()
    model = onnx.load(str(src_dir / "model.onnx"))
    save_external(model, dst_dir)
    print(f"[consolidate] done in {time.time() - t0:.1f}s", flush=True)


def convert_fp16(src_dir: Path, dst_dir: Path) -> None:
    """Convert backbone to fp16 while keeping rotary embeddings and MELD head in fp32."""
    t0 = time.time()
    m = onnx.load(str(src_dir / "model.onnx"))

    def is_fp32_node(node: onnx.NodeProto) -> bool:
        return node.name.startswith("/backbone/rotary_emb") or not node.name.startswith(
            "/backbone/"
        )

    block = {n.name for n in m.graph.node if n.op_type != "Constant" and is_fp32_node(n)}

    # Unnamed constants are shared across the graph: give fp32 nodes their own copy so
    # fp16 conversion does not downcast constants read by fp32 rotary/head ops.
    consts = {n.output[0]: n for n in m.graph.node if n.op_type == "Constant"}
    copies: dict[str, onnx.NodeProto] = {}
    for n in m.graph.node:
        if n.name in block:
            for k, inp in enumerate(n.input):
                if inp in consts:
                    if inp not in copies:
                        c = onnx.NodeProto()
                        c.CopyFrom(consts[inp])
                        c.name = consts[inp].name + "_fp32"
                        c.output[0] = inp + "_fp32"
                        copies[inp] = c
                    n.input[k] = inp + "_fp32"
    m.graph.node.extend(copies.values())
    block |= {c.name for c in copies.values()}
    block_list = list(block)

    original = {n.name for n in m.graph.node}
    m16 = float16.convert_float_to_float16(
        m, keep_io_types=True, disable_shape_infer=True, node_block_list=block_list
    )

    # The converter leaves Cast(to=float) nodes alone, so traced `.to(dtype)` casts in
    # the layers would hand fp32 to fp16 ops. Point backbone casts at fp16, including the
    # rotary subgraph's cos/sin outputs (angles stay fp32; applying them runs in fp16).
    for n in m16.graph.node:
        if (
            n.op_type == "Cast"
            and n.name in original
            and (
                n.name not in block
                or n.name in ("/backbone/rotary_emb/Cast_1", "/backbone/rotary_emb/Cast_2")
            )
        ):
            for a in n.attribute:
                if a.name == "to" and a.i == onnx.TensorProto.FLOAT:
                    a.i = onnx.TensorProto.FLOAT16

    # The converter also casts fp32 nodes' outputs to fp16 when only fp32 nodes or the
    # fp32 graph outputs read them (inside the head). Force those casts back to fp32.
    users: dict[str, list[onnx.NodeProto]] = {}
    for n in m16.graph.node:
        for inp in n.input:
            users.setdefault(inp, []).append(n)
    prod = {out: n for n in m16.graph.node for out in n.output}

    fixed = 0
    for n in m16.graph.node:
        if n.op_type == "Cast" and n.name not in original:
            p = prod.get(n.input[0])
            if (
                p is not None
                and p.name in block
                and all(u.name in block for u in users.get(n.output[0], []))
            ):
                for a in n.attribute:
                    if a.name == "to" and a.i != onnx.TensorProto.FLOAT:
                        a.i = onnx.TensorProto.FLOAT
                        fixed += 1

    outs = {o.name for o in m16.graph.output}
    for o in m16.graph.output:
        o.type.tensor_type.elem_type = onnx.TensorProto.FLOAT
    keep = [v for v in m16.graph.value_info if v.name not in outs]
    del m16.graph.value_info[:]
    m16.graph.value_info.extend(keep)

    save_external(m16, dst_dir)
    print(f"[fp16] fixed {fixed} head casts in {time.time() - t0:.1f}s", flush=True)


def quantize_q4f16(src_dir: Path, dst_dir: Path) -> None:
    t0 = time.time()
    m = onnx.load(str(src_dir / "model.onnx"))
    cfg = DefaultWeightOnlyQuantConfig(
        block_size=32,
        is_symmetric=True,
        accuracy_level=4,
        op_types_to_quantize=("MatMul", "Gather"),
        quant_axes=(("MatMul", 0), ("Gather", 1)),
    )
    quantizer = MatMulNBitsQuantizer(m, algo_config=cfg)
    quantizer.process()
    save_external(quantizer.model.model, dst_dir)
    print(f"[q4f16] quantized in {time.time() - t0:.1f}s", flush=True)
