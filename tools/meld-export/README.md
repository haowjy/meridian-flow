# MELD Browser Export (`tools/meld-export`)

Reproducible offline build for Flow's browser MELD detector (`odeveloper/meld` v2 on `jhu-clsp/ettin-encoder-1b`), exported with the style head inside the ONNX graph and quantized to 4-bit `q4f16`.

## What It Produces

Running the pipeline writes `dist/v2-q4f16-r1/` (git-ignored):

| File | Size | Purpose |
|---|---:|---|
| `model.onnx` | ~1.0 MB | ONNX graph (`input_ids`, `attention_mask` -> `c_tok`, `s_tok`, `o_tok`) |
| `model.onnx_data` | ~551.7 MB | External weights (`q4f16`: 4-bit block-32 symmetric `MatMul`/`Gather`, fp16 backbone, fp32 rotary & head) |
| `tokenizer.json` | ~3.4 MB | Tokenizer vocabulary and rules from `odeveloper/meld` |
| `tokenizer_config.json` | 380 B | Special token configuration |
| `manifest.json` | ~1 KB | Byte sizes, SHA-256 digests, calibration constants, and verification summary |

`manifest.json` is for build/deploy inspection; Flow compiles the sizes, SHA-256 digests, and calibration constants into `apps/app/src/core/prose-check/model-spec.ts`.

## Pinned Source & Calibration Constants

- **Model snapshot:** `odeveloper/meld` revision `71d48f8e8be43885f86553565537ed015bff480a` (bundles `config.json`, `model.safetensors`, `meld.py`, `meld_config.json`, and tokenizer files for `jhu-clsp/ettin-encoder-1b`; no separate backbone download).
- **`rho`: `0.25`** — from `meld_config.json` (`"rho": 0.25` and `scoring_contract.rho`), used in `meld.py` `Scorer.__init__`.
- **`clip`: `30`** — from `meld.py` `Meld.token_scores` (`(logit_g - human).clamp(-30.0, 30.0)`).
- **`scoreOffset`: `2.009`** — from `meld_config.json` (`score_offsets.overall.fpr_0.01 = 2.008819580078125`, rounded to 3 decimals), used in `meld.py` `Scorer.__init__`.

## How to Run

Requires `uv` and Python 3.12 (all package versions are pinned in `pyproject.toml` and `uv.lock`):

```bash
cd tools/meld-export
uv run meld-export
```

This runs the full pipeline in one command:

1. **reference**: scores the 39 reference paragraphs (`data/human.json`, `data/ai.json`) with PyTorch `Scorer`
2. **export**: traces `MeldHead` to fp32 ONNX (`opset_version=18`, `dynamo=False`)
3. **consolidate**: packs fp32 weights into a single external data file
4. **fp16**: converts the backbone to fp16 while preserving fp32 rotary embeddings and style head
5. **q4f16**: quantizes `MatMul` and `Gather` weights to 4-bit block-32 symmetric
6. **package & verify**: stages `dist/v2-q4f16-r1/`, runs `onnxruntime` CPU over the 39 paragraphs, and fails unless `flipsAt05 == 0` and `meanAbsDrift <= 0.30`

Useful flags:

- `uv run meld-export --skip-ref`: reuse committed `data/ref.json` instead of re-running PyTorch reference scoring
- `uv run meld-export --verify-only`: re-verify an existing `dist/v2-q4f16-r1/model.onnx` against `data/ref.json`

## Runtime & Memory

Measured on Apple M4 Pro (48 GB RAM):

- **Wall time:** ~165–175 s end-to-end (~64 s loading PyTorch for reference scoring, ~7 s fp32 ONNX export, ~94 s consolidation + fp16 + q4f16 + verification).
- **Peak memory:** ~9.7 GB RSS during the fp32 ONNX export (`dynamo=False`). Give the machine at least 16 GB RAM.

## Uploading to the Model Host (Cloudflare R2)

Artifacts are served from the `meridian-flow-models` R2 bucket, public at `https://models.meridian-flow.com/meld/<version>/` (for example, `v2-q4f16-r1`):

- **CORS** (`Access-Control-Allow-Origin: *`, `Access-Control-Expose-Headers: Content-Length, Content-Range, ETag`) is a bucket CORS policy on `meridian-flow-models`.
- **`Cross-Origin-Resource-Policy: cross-origin`** and **`Cache-Control: public, max-age=31536000, immutable`** come from two response-header transform rules on the `meridian-flow.com` zone, not from object metadata.

Uploading is rare (once per model version) and done by hand. No standing credential exists for
this bucket; keep it that way, and never put one in `.env`: the app only reads the public URL. Each
upload mints a short-lived token, uses it, and revokes it.

`cf r2 objects put` caps a request at 300 MB, so `model.onnx_data` (~552 MB) goes through R2's
S3-compatible endpoint as a multipart upload, which needs S3 keys from an R2 API token. Run these
from outside any repository, so `cf` uses your OAuth login rather than a `.env` token (the login
needs token management; `cf auth login` grants it).

1. Mint a token that can only read and write objects in this bucket, expiring in 2 hours:

   ```bash
   cf accounts tokens permission-groups list   # ids of "Workers R2 Storage Bucket Item Write" and "... Read"
   cf accounts tokens create --name meld-model-upload-temp \
     --expires-on "$(date -u -v+2H +%Y-%m-%dT%H:%M:%SZ)" \
     --policies '[{"effect":"allow","permission_groups":[{"id":"<write-id>"},{"id":"<read-id>"}],
       "resources":{"com.cloudflare.edge.r2.bucket.<account-id>_default_meridian-flow-models":"*"}}]'
   ```

   The S3 access key ID is the token's `id`; the secret is the SHA-256 hex of its `value`.

2. Upload the four files from `dist/<version>/` to `meld/<version>/` with any S3 client against
   `https://<account-id>.r2.cloudflarestorage.com`, for example boto3's `upload_file`, which
   switches to multipart above its threshold.

3. Check each file over the public URL against `manifest.json`:

   ```bash
   curl -s https://models.meridian-flow.com/meld/<version>/model.onnx_data | shasum -a 256
   ```

4. Revoke the token at once, and delete anything that held its keys:

   ```bash
   cf accounts tokens delete <token-id> -f
   ```

A new version also means a new `modelVersion` and new sizes and digests in
`apps/app/src/core/prose-check/model-spec.ts`; the versioned path keeps old browsers on the files
they verified.
