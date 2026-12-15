MELD_REPO_ID = "odeveloper/meld"
MELD_REVISION = "71d48f8e8be43885f86553565537ed015bff480a"
# odeveloper/meld bundles ModernBERT/Ettin-1B config.json and weights directly;
# this records the backbone repo named in meld_config.json without a second HF fetch.
BACKBONE_REPO_ID = "jhu-clsp/ettin-encoder-1b"

MODEL_VERSION = "v2-q4f16-r1"

# Hardcoded in meld.py: Meld.token_scores clamps (logit_g - human) to [-30.0, 30.0].
CALIBRATION_CLIP = 30

MAX_FLIPS_AT_05 = 0
MAX_MEAN_ABS_DRIFT = 0.30

SHIPPED_FILES = (
    "model.onnx",
    "model.onnx_data",
    "tokenizer.json",
    "tokenizer_config.json",
)
