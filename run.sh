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

echo "==> [1/4] Extracting cards from imports/"
uv run python scripts/extract_cards_v2.py

echo "==> [2/4] Embedding + clustering"
# Embedding is the one heavy step (hours on CPU for a big corpus). If Modal is
# configured, GPU-embed into the shared cache first; the local step then finds
# everything cached. Opt out with SEMANTIC_ATLAS_NO_MODAL=1.
if [ -z "${SEMANTIC_ATLAS_NO_MODAL:-}" ] && [ -f "$HOME/.modal.toml" ]; then
  echo "    Modal detected — GPU-embedding via scripts/embed_modal.py"
  uv run --with modal python scripts/embed_modal.py
fi
uv run python scripts/embed_and_cluster_v2.py

echo "==> [3/4] BERTopic hierarchy + 3D coordinates"
uv run python scripts/bertopic_hierarchy.py

# The viewer is served by Vite from three-app/public/, so it can only read files
# under that directory. Publish the four files it fetches from data/ into it.
echo "==> [4/4] Publishing viewer data to three-app/public/data/"
DATA_DIR="${SEMANTIC_ATLAS_DATA:-data}"
VIEWER_DATA="three-app/public/data"
mkdir -p "$VIEWER_DATA"
for f in umap_3d.jsonl topic_levels.json topic_labels.json cards_v2.jsonl; do
  cp "$DATA_DIR/$f" "$VIEWER_DATA/$f"
done

echo "==> Done. Visualization data is in $DATA_DIR/ and published to $VIEWER_DATA/."
echo "    Explore it:  cd three-app && pnpm install && pnpm dev"
