#!/usr/bin/env bash
# Run the full Semantic Atlas pipeline: imports/*.zip -> data/ visualization files.
# Uses uv to manage Python + dependencies, so you don't touch a virtualenv yourself.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is not installed. Install it with:" >&2
  echo "  curl -LsSf https://astral.sh/uv/install.sh | sh" >&2
  echo "…or run the pipeline in Docker instead:  docker compose up pipeline" >&2
  exit 1
fi

# Create the env (if needed) and install pinned deps. Fast and cached after first run.
uv venv --python 3.12 >/dev/null 2>&1 || true
echo "==> Syncing dependencies (uv)"
uv pip install --quiet -r requirements.txt

echo "==> [1/3] Extracting cards from imports/"
uv run python scripts/extract_cards_v2.py

echo "==> [2/3] Embedding + clustering"
uv run python scripts/embed_and_cluster_v2.py

echo "==> [3/3] BERTopic hierarchy + 3D coordinates"
uv run python scripts/bertopic_hierarchy.py

echo "==> Done. Visualization data is in data/."
