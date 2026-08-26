#!/bin/bash
# Pre-download the local Whisper models into ./models/ so the app runs fully
# offline from first use. Optional: without these files the app automatically
# streams the models from the HuggingFace CDN on first use and caches them in
# the browser.
#
# Sizes are verified byte-exact after download (the HF CDN occasionally
# truncates large files silently).
set -e
cd "$(dirname "$0")/.."

download() {  # path url expected_bytes
  mkdir -p "$(dirname "$1")"
  for i in $(seq 1 40); do
    cur=$(stat -f%z "$1" 2>/dev/null || stat -c%s "$1" 2>/dev/null || echo 0)
    if [ "$cur" -eq "$3" ]; then echo "OK $1"; return 0; fi
    curl -L -C - --retry 5 --retry-delay 2 -o "$1" "$2" || true
    sleep 1
  done
  echo "FAILED $1 (got $cur, want $3)"; return 1
}

SMALL="https://huggingface.co/onnx-community/whisper-small/resolve/main"
LARGE="https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/main"

# whisper-small (fp16 encoder + q4 decoder, ~410MB)
download "models/onnx-community/whisper-small/onnx/encoder_model_fp16.onnx" \
         "$SMALL/onnx/encoder_model_fp16.onnx" 176607756
download "models/onnx-community/whisper-small/onnx/decoder_model_merged_q4.onnx" \
         "$SMALL/onnx/decoder_model_merged_q4.onnx" 233149327

# whisper-large-v3-turbo (q4f16 — the WebGPU-safe quantization, ~564MB)
download "models/onnx-community/whisper-large-v3-turbo/onnx/encoder_model_q4f16.onnx" \
         "$LARGE/onnx/encoder_model_q4f16.onnx" 369974078
download "models/onnx-community/whisper-large-v3-turbo/onnx/decoder_model_merged_q4f16.onnx" \
         "$LARGE/onnx/decoder_model_merged_q4f16.onnx" 193505017

echo "=== all models ready ==="
