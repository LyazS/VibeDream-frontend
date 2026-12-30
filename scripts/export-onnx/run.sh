#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work="$PWD/.onnx-export.local"
export UV_CACHE_DIR="$work/cache/uv" XDG_CACHE_HOME="$work/cache"
export HF_HUB_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 CUDA_VISIBLE_DEVICES=""
if [[ ! -x "$work/venv/bin/python" ]]; then
  uv venv --python 3.11 "$work/venv"
fi
python="$work/venv/bin/python"
uv pip install --python "$python" -r scripts/export-onnx/requirements.txt
exec "$python" -u scripts/export-onnx/export.py "$@"
