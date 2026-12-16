#!/usr/bin/env bash
# Download one openly licensed face clip for the "recorded clip" mode.
# MCD-rPPG dataset (kyegorov/mcd_rppg on Hugging Face), CC BY 4.0 -
# Egorov et al., "Gaze into the Heart", ACM MM 2025. Subject 1020, phone camera (Iriun), resting.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p media
name=1020_IriunWebcam_before
curl -fL -o "media/$name.avi" "https://huggingface.co/datasets/kyegorov/mcd_rppg/resolve/main/video/$name.avi"
ffmpeg -v error -y -i "media/$name.avi" -c:v libx264 -preset veryfast -pix_fmt yuv420p -r 24 -an "media/$name.mp4"
rm "media/$name.avi"
echo "saved media/$name.mp4"
