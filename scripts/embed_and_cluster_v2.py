#!/usr/bin/env python3
"""
Improved embedding + clustering pipeline:
- Embeds chunks, then pools to conversation-level
- Clusters on embeddings (or UMAP-15D), NOT on 2D
- 2D/3D UMAP only for visualization
"""

import os
import json
import time
import hashlib
import numpy as np
from pathlib import Path

# Heavy ML deps (sentence_transformers, umap, hdbscan, sklearn) are imported lazily
# inside main(), so this module loads with just numpy and the pure helpers below
# stay unit-testable without the full ML stack installed.

MODEL_NAME = "nomic-ai/nomic-embed-text-v2-moe"

# Chunk embedding config
BATCH_SIZE = 32

# Clustering config - cluster in higher dims, NOT 2D
UMAP_CLUSTER_DIM = 15
UMAP_N_NEIGHBORS = 15
UMAP_MIN_DIST = 0.0  # Tighter for clustering
HDBSCAN_MIN_CLUSTER_SIZE = 10
HDBSCAN_MIN_SAMPLES = 5

# Visualization config
UMAP_VIZ_DIM = 2
UMAP_VIZ_MIN_DIST = 0.1  # Spread out for viz

K_NEIGHBORS = 10

# Repo-relative path (override with env var). No more hardcoded /app/... .
REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))


def hash_text(text: str) -> str:
    """Stable hash of chunk text — the embedding cache key."""
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def load_embedding_cache(data_dir: Path, model_name: str) -> dict:
    """Load the per-chunk embedding cache as {text_hash: vector}.

    Returns empty if absent or built with a different model (vectors wouldn't match).
    """
    npy = data_dir / "embedding_cache.npy"
    meta = data_dir / "embedding_cache.json"
    if not (npy.exists() and meta.exists()):
        return {}
    info = json.loads(meta.read_text())
    if info.get("model") != model_name:
        print(f"  Cache was built with {info.get('model')!r}, need {model_name!r} — ignoring it")
        return {}
    vecs = np.load(npy)
    return dict(zip(info["hashes"], vecs))


def save_embedding_cache(data_dir: Path, model_name: str, cache: dict) -> None:
    hashes = list(cache.keys())
    vecs = np.array([cache[h] for h in hashes], dtype=np.float32)
    np.save(data_dir / "embedding_cache.npy", vecs)
    (data_dir / "embedding_cache.json").write_text(json.dumps({
        "model": model_name,
        "dim": int(vecs.shape[1]) if vecs.size else 0,
        "hashes": hashes,
    }))


def load_jsonl(path: Path) -> list[dict]:
    records = []
    with open(path) as f:
        for line in f:
            if line.strip():
                records.append(json.loads(line))
    return records


def save_jsonl(path: Path, records: list[dict]):
    with open(path, "w") as f:
        for r in records:
            f.write(json.dumps(r) + "\n")


def pool_chunk_embeddings(
    chunk_embeddings: np.ndarray,
    chunk_to_card: list[str],
    card_ids: list[str],
    method: str = "mean"
) -> np.ndarray:
    """
    Pool chunk embeddings to card-level embeddings.
    Methods: 'mean', 'first', 'centroid_top_k'
    """
    card_id_to_idx = {cid: i for i, cid in enumerate(card_ids)}
    n_cards = len(card_ids)
    dim = chunk_embeddings.shape[1]
    
    # Group chunks by card
    card_chunks = {cid: [] for cid in card_ids}
    for i, cid in enumerate(chunk_to_card):
        card_chunks[cid].append(i)
    
    pooled = np.zeros((n_cards, dim), dtype=np.float32)
    
    for cid, chunk_indices in card_chunks.items():
        card_idx = card_id_to_idx[cid]
        if not chunk_indices:
            continue
        
        chunk_vecs = chunk_embeddings[chunk_indices]
        
        if method == "mean":
            pooled[card_idx] = chunk_vecs.mean(axis=0)
        elif method == "first":
            pooled[card_idx] = chunk_vecs[0]
        elif method == "centroid_top_k":
            # Mean, then pick top-k closest chunks to centroid
            centroid = chunk_vecs.mean(axis=0)
            if len(chunk_vecs) <= 3:
                pooled[card_idx] = centroid
            else:
                # Cosine similarity to centroid
                norms = np.linalg.norm(chunk_vecs, axis=1, keepdims=True)
                chunk_vecs_normed = chunk_vecs / (norms + 1e-8)
                centroid_normed = centroid / (np.linalg.norm(centroid) + 1e-8)
                sims = chunk_vecs_normed @ centroid_normed
                top_k = min(3, len(sims))
                top_indices = np.argsort(sims)[-top_k:]
                pooled[card_idx] = chunk_vecs[top_indices].mean(axis=0)
        else:
            pooled[card_idx] = chunk_vecs.mean(axis=0)
    
    # Normalize pooled embeddings
    norms = np.linalg.norm(pooled, axis=1, keepdims=True)
    pooled = pooled / (norms + 1e-8)
    
    return pooled


def main():
    start_time = time.time()
    
    # 1. Load chunks
    print("=" * 60)
    print("STEP 1: Loading chunks")
    print("=" * 60)
    
    chunks_path = DATA_DIR / "chunks_v2.jsonl"
    if not chunks_path.exists():
        print(f"ERROR: {chunks_path} not found. Run extract_cards_v2.py first.")
        return
    
    chunks = load_jsonl(chunks_path)
    print(f"Loaded {len(chunks)} chunks")
    
    # Also load cards for metadata
    cards = load_jsonl(DATA_DIR / "cards_v2.jsonl")
    card_ids = [c['id'] for c in cards]
    print(f"Loaded {len(cards)} cards")
    
    chunk_to_card = [c['id'] for c in chunks]
    
    # 2. Embed chunks — cached by content hash, so only new/changed chunks are embedded
    print("\n" + "=" * 60)
    print(f"STEP 2: Embedding chunks with {MODEL_NAME}")
    print("=" * 60)

    hashes = [hash_text(c["chunk_text"]) for c in chunks]
    cache = load_embedding_cache(DATA_DIR, MODEL_NAME)
    missing = [i for i, h in enumerate(hashes) if h not in cache]
    print(f"{len(chunks)} chunks: {len(chunks) - len(missing)} cached, {len(missing)} to embed")

    if missing:
        from sentence_transformers import SentenceTransformer
        model = SentenceTransformer(MODEL_NAME, trust_remote_code=True)

        texts = [f"search_document: {chunks[i]['chunk_text']}" for i in missing]
        embed_start = time.time()
        new_vecs = model.encode(
            texts,
            show_progress_bar=True,
            batch_size=BATCH_SIZE,
            normalize_embeddings=True,  # L2 normalize
        )
        print(f"Embedding took {(time.time() - embed_start) / 60:.1f} minutes")

        for j, i in enumerate(missing):
            cache[hashes[i]] = np.asarray(new_vecs[j], dtype=np.float32)
        save_embedding_cache(DATA_DIR, MODEL_NAME, cache)
        print(f"Cache now holds {len(cache)} chunk embeddings")

    # Assemble chunk embeddings in current chunk order from the cache
    chunk_embeddings = np.array([cache[h] for h in hashes], dtype=np.float32)
    print(f"Shape: {chunk_embeddings.shape}")
    
    # 3. Pool to card-level
    print("\n" + "=" * 60)
    print("STEP 3: Pooling chunks to card-level embeddings")
    print("=" * 60)
    
    card_embeddings = pool_chunk_embeddings(
        chunk_embeddings, 
        chunk_to_card, 
        card_ids,
        method="mean"  # or "centroid_top_k"
    )
    print(f"Card embeddings shape: {card_embeddings.shape}")
    
    np.save(DATA_DIR / "embeddings_v2.npy", card_embeddings)
    print(f"Saved to {DATA_DIR / 'embeddings_v2.npy'}")
    
    # 4. UMAP for clustering (higher dim)
    print("\n" + "=" * 60)
    print(f"STEP 4: UMAP {UMAP_CLUSTER_DIM}D for clustering")
    print("=" * 60)
    
    import umap
    umap_start = time.time()
    reducer_cluster = umap.UMAP(
        n_neighbors=UMAP_N_NEIGHBORS,
        min_dist=UMAP_MIN_DIST,
        n_components=UMAP_CLUSTER_DIM,
        metric="cosine",
        random_state=42,
    )
    coords_cluster = reducer_cluster.fit_transform(card_embeddings)
    print(f"UMAP-{UMAP_CLUSTER_DIM}D took {(time.time() - umap_start)/60:.1f} minutes")
    
    # 5. HDBSCAN on high-dim UMAP (NOT 2D!)
    print("\n" + "=" * 60)
    print(f"STEP 5: HDBSCAN clustering on {UMAP_CLUSTER_DIM}D UMAP")
    print("=" * 60)
    
    import hdbscan
    cluster_start = time.time()
    clusterer = hdbscan.HDBSCAN(
        min_cluster_size=HDBSCAN_MIN_CLUSTER_SIZE,
        min_samples=HDBSCAN_MIN_SAMPLES,
        metric="euclidean",
        cluster_selection_method="eom",
    )
    cluster_labels = clusterer.fit_predict(coords_cluster)
    
    n_clusters = len(set(cluster_labels)) - (1 if -1 in cluster_labels else 0)
    n_noise = (cluster_labels == -1).sum()
    print(f"HDBSCAN took {time.time() - cluster_start:.1f}s")
    print(f"Found {n_clusters} clusters, {n_noise} noise ({100*n_noise/len(cards):.1f}%)")
    
    # 6. UMAP for visualization (2D)
    print("\n" + "=" * 60)
    print("STEP 6: UMAP 2D for visualization")
    print("=" * 60)
    
    viz_start = time.time()
    reducer_viz = umap.UMAP(
        n_neighbors=UMAP_N_NEIGHBORS,
        min_dist=UMAP_VIZ_MIN_DIST,
        n_components=UMAP_VIZ_DIM,
        metric="cosine",
        random_state=42,
    )
    coords_2d = reducer_viz.fit_transform(card_embeddings)
    print(f"UMAP-2D took {(time.time() - viz_start)/60:.1f} minutes")
    
    # Save 2D coords
    umap_records = [
        {"id": card_ids[i], "x": float(coords_2d[i, 0]), "y": float(coords_2d[i, 1])}
        for i in range(len(card_ids))
    ]
    save_jsonl(DATA_DIR / "umap_2d_v2.jsonl", umap_records)
    
    # 7. kNN in embedding space
    print("\n" + "=" * 60)
    print("STEP 7: Computing k-nearest neighbors")
    print("=" * 60)
    
    from sklearn.neighbors import NearestNeighbors
    nn = NearestNeighbors(n_neighbors=K_NEIGHBORS + 1, metric="cosine")
    nn.fit(card_embeddings)
    distances, indices = nn.kneighbors(card_embeddings)
    
    neighbor_records = [
        {"id": card_ids[i], "neighbor_ids": [card_ids[j] for j in indices[i, 1:]]}
        for i in range(len(card_ids))
    ]
    save_jsonl(DATA_DIR / "neighbors_v2.jsonl", neighbor_records)
    
    # 8. Combined output
    print("\n" + "=" * 60)
    print("STEP 8: Creating combined conversations_v2.jsonl")
    print("=" * 60)
    
    combined = []
    for i, card in enumerate(cards):
        combined.append({
            "id": card["id"],
            "source": card["source"],
            "title": card["title"],
            "card_text": card["card_text"][:500],
            "char_count": card["char_count"],
            "turn_count": card["turn_count"],
            "chunk_count": card["chunk_count"],
            "x": float(coords_2d[i, 0]),
            "y": float(coords_2d[i, 1]),
            "cluster": int(cluster_labels[i]),
            "neighbor_ids": [card_ids[j] for j in indices[i, 1:6]],
        })
    save_jsonl(DATA_DIR / "conversations_v2.jsonl", combined)
    
    # Summary
    total_time = time.time() - start_time
    print("\n" + "=" * 60)
    print("DONE")
    print("=" * 60)
    print(f"Total time: {total_time/60:.1f} minutes")
    print(f"\nOutputs in {DATA_DIR}:")
    print(f"  - embedding_cache.npy      (reused across runs; {len(cache)} chunk vectors)")
    print(f"  - embeddings_v2.npy        ({card_embeddings.nbytes / 1024 / 1024:.1f}MB)")
    print(f"  - umap_2d_v2.jsonl")
    print(f"  - neighbors_v2.jsonl       (k={K_NEIGHBORS})")
    print(f"  - conversations_v2.jsonl   ({n_clusters} clusters)")


if __name__ == "__main__":
    main()
