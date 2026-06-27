#!/usr/bin/env python3
"""
GPU-accelerated embedding via Modal — an optional, much faster alternative to the
local CPU embedding step (the one compute-bound stage in the pipeline).

It runs only `model.encode` on a GPU and writes results into the SAME content-hash
cache as embed_and_cluster_v2.py (data/embedding_cache.{npy,json}). Afterwards the
rest of the pipeline runs locally and finds every embedding already cached.

Usage (needs `modal` + a configured token: https://modal.com/docs):
    uv run --with modal python scripts/embed_modal.py
    uv run python scripts/embed_and_cluster_v2.py   # cache hit → no embedding
    uv run python scripts/bertopic_hierarchy.py

On CPU this step is ~50 min for ~3k chunks; on a Modal GPU it's a couple of minutes.
"""
import sys
from pathlib import Path

import modal

GPU = "A10G"

# Persist the HuggingFace model download between runs so only the first run pays for it.
hf_cache = modal.Volume.from_name("semantic-atlas-hf-cache", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("sentence-transformers>=3.0", "einops>=0.7", "numpy>=1.26,<3")
    .env({"HF_HOME": "/cache/huggingface"})
)

app = modal.App("semantic-atlas-embed")


@app.function(gpu=GPU, image=image, volumes={"/cache": hf_cache}, timeout=1800)
def embed_remote(texts: list[str], model_name: str, batch_size: int):
    """Encode texts on a GPU and return an (N, dim) float32 array."""
    import numpy as np
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer(model_name, trust_remote_code=True)
    vecs = model.encode(
        texts,
        batch_size=batch_size,
        normalize_embeddings=True,
        show_progress_bar=True,
    )
    hf_cache.commit()  # persist the downloaded model for next time
    return np.asarray(vecs, dtype="float32")


def main():
    import numpy as np

    # Imported here (not at module top) so the Modal container — which only ships
    # embed_modal.py — never tries to import this sibling module and fail. These
    # are local-only: the remote function gets everything it needs via arguments.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from embed_and_cluster_v2 import (
        MODEL_NAME,
        DATA_DIR,
        BATCH_SIZE,
        hash_text,
        load_jsonl,
        load_embedding_cache,
        save_embedding_cache,
    )

    chunks_path = DATA_DIR / "chunks_v2.jsonl"
    if not chunks_path.exists():
        print(f"ERROR: {chunks_path} not found. Run extract_cards_v2.py first.")
        return

    chunks = load_jsonl(chunks_path)
    hashes = [hash_text(c["chunk_text"]) for c in chunks]
    cache = load_embedding_cache(DATA_DIR, MODEL_NAME)

    # One embedding per unique missing hash (identical chunks share a vector).
    missing = {}
    for i, h in enumerate(hashes):
        if h not in cache:
            missing.setdefault(h, i)

    print(f"{len(chunks)} chunks: {len(chunks) - sum(h not in cache for h in hashes)} "
          f"cached, {len(missing)} unique to embed on Modal {GPU}")
    if not missing:
        print("Nothing to embed — cache already complete.")
        return

    keys = list(missing.keys())
    texts = [f"search_document: {chunks[missing[k]]['chunk_text']}" for k in keys]

    with app.run():
        vecs = embed_remote.remote(texts, MODEL_NAME, BATCH_SIZE * 2)

    for k, v in zip(keys, vecs):
        cache[k] = np.asarray(v, dtype="float32")
    save_embedding_cache(DATA_DIR, MODEL_NAME, cache)
    print(f"✓ Embedded {len(keys)} chunks on Modal {GPU}. Cache now holds {len(cache)}.")


if __name__ == "__main__":
    main()
