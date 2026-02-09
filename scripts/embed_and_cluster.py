#!/usr/bin/env python3
"""
Full embedding + clustering pipeline for conversation visualization.

Outputs:
  - data/embeddings.npy          (5155 x 768 float32)
  - data/umap_2d.jsonl           (id, x, y)
  - data/clusters.jsonl          (id, cluster, is_noise)
  - data/neighbors.jsonl         (id, neighbor_ids[])
  - data/conversations.jsonl     (full card data + cluster + umap coords)
"""

import json
import time
import numpy as np
from pathlib import Path
from sentence_transformers import SentenceTransformer
import umap
import hdbscan
from sklearn.neighbors import NearestNeighbors

MAX_CHARS = 2000
K_NEIGHBORS = 10
UMAP_N_NEIGHBORS = 15
UMAP_MIN_DIST = 0.1
HDBSCAN_MIN_CLUSTER_SIZE = 10
HDBSCAN_MIN_SAMPLES = 5

DATA_DIR = Path("/app/data")


def load_cards(path: Path) -> list[dict]:
    cards = []
    with open(path) as f:
        for line in f:
            if line.strip():
                cards.append(json.loads(line))
    return cards


def truncate_text(text: str, max_chars: int = MAX_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + "..."


def save_jsonl(path: Path, records: list[dict]):
    with open(path, "w") as f:
        for r in records:
            f.write(json.dumps(r) + "\n")


def main():
    start_time = time.time()
    
    # 1. Load cards
    print("=" * 60)
    print("STEP 1: Loading cards")
    print("=" * 60)
    cards = load_cards(DATA_DIR / "cards.jsonl")
    print(f"Loaded {len(cards)} cards")
    
    # Prepare texts with nomic prefix (required for nomic models)
    texts = [f"search_document: {truncate_text(c['card_text'])}" for c in cards]
    print(f"Truncated to max {MAX_CHARS} chars")
    
    # 2. Embed (or load existing)
    print("\n" + "=" * 60)
    print("STEP 2: Embedding with nomic-embed-text-v2-moe")
    print("=" * 60)
    
    embeddings_path = DATA_DIR / "embeddings.npy"
    if embeddings_path.exists():
        print(f"Loading existing embeddings from {embeddings_path}")
        embeddings = np.load(embeddings_path)
        print(f"Shape: {embeddings.shape}")
    else:
        model = SentenceTransformer("nomic-ai/nomic-embed-text-v2-moe", trust_remote_code=True)
        
        embed_start = time.time()
        embeddings = model.encode(texts, show_progress_bar=True, batch_size=32)
        embed_time = time.time() - embed_start
        print(f"Embedding took {embed_time/60:.1f} minutes")
        print(f"Shape: {embeddings.shape}")
        
        # Save embeddings
        np.save(embeddings_path, embeddings.astype(np.float32))
        print(f"Saved embeddings to {embeddings_path}")
    
    # 3. UMAP projection
    print("\n" + "=" * 60)
    print("STEP 3: UMAP 2D projection")
    print("=" * 60)
    umap_start = time.time()
    reducer = umap.UMAP(
        n_neighbors=UMAP_N_NEIGHBORS,
        min_dist=UMAP_MIN_DIST,
        n_components=2,
        metric="cosine",
        random_state=42,
    )
    coords_2d = reducer.fit_transform(embeddings)
    umap_time = time.time() - umap_start
    print(f"UMAP took {umap_time/60:.1f} minutes")
    
    # Save UMAP coordinates
    umap_records = [
        {"id": cards[i]["id"], "x": float(coords_2d[i, 0]), "y": float(coords_2d[i, 1])}
        for i in range(len(cards))
    ]
    save_jsonl(DATA_DIR / "umap_2d.jsonl", umap_records)
    print(f"Saved UMAP coordinates to {DATA_DIR / 'umap_2d.jsonl'}")
    
    # 4. HDBSCAN clustering
    print("\n" + "=" * 60)
    print("STEP 4: HDBSCAN clustering")
    print("=" * 60)
    cluster_start = time.time()
    clusterer = hdbscan.HDBSCAN(
        min_cluster_size=HDBSCAN_MIN_CLUSTER_SIZE,
        min_samples=HDBSCAN_MIN_SAMPLES,
        metric="euclidean",
        cluster_selection_method="eom",
    )
    cluster_labels = clusterer.fit_predict(coords_2d)  # Cluster on 2D coords
    cluster_time = time.time() - cluster_start
    
    n_clusters = len(set(cluster_labels)) - (1 if -1 in cluster_labels else 0)
    n_noise = (cluster_labels == -1).sum()
    print(f"HDBSCAN took {cluster_time:.1f} seconds")
    print(f"Found {n_clusters} clusters, {n_noise} noise points ({100*n_noise/len(cards):.1f}%)")
    
    # Save clusters
    cluster_records = [
        {"id": cards[i]["id"], "cluster": int(cluster_labels[i]), "is_noise": bool(cluster_labels[i] == -1)}
        for i in range(len(cards))
    ]
    save_jsonl(DATA_DIR / "clusters.jsonl", cluster_records)
    print(f"Saved clusters to {DATA_DIR / 'clusters.jsonl'}")
    
    # 5. kNN neighbors (in embedding space for semantic similarity)
    print("\n" + "=" * 60)
    print("STEP 5: Computing k-nearest neighbors")
    print("=" * 60)
    knn_start = time.time()
    nn = NearestNeighbors(n_neighbors=K_NEIGHBORS + 1, metric="cosine")  # +1 because self is included
    nn.fit(embeddings)
    distances, indices = nn.kneighbors(embeddings)
    knn_time = time.time() - knn_start
    print(f"kNN took {knn_time:.1f} seconds")
    
    # Save neighbors (exclude self, which is always first)
    neighbor_records = [
        {"id": cards[i]["id"], "neighbor_ids": [cards[j]["id"] for j in indices[i, 1:]]}
        for i in range(len(cards))
    ]
    save_jsonl(DATA_DIR / "neighbors.jsonl", neighbor_records)
    print(f"Saved neighbors to {DATA_DIR / 'neighbors.jsonl'}")
    
    # 6. Combined output for visualization
    print("\n" + "=" * 60)
    print("STEP 6: Creating combined conversations.jsonl")
    print("=" * 60)
    combined = []
    for i, card in enumerate(cards):
        combined.append({
            "id": card["id"],
            "source": card["source"],
            "title": card["title"],
            "card_text": card["card_text"][:500],  # Truncate for viz
            "char_count": card["char_count"],
            "x": float(coords_2d[i, 0]),
            "y": float(coords_2d[i, 1]),
            "cluster": int(cluster_labels[i]),
            "neighbor_ids": [cards[j]["id"] for j in indices[i, 1:6]],  # Top 5 neighbors
        })
    save_jsonl(DATA_DIR / "conversations.jsonl", combined)
    print(f"Saved combined data to {DATA_DIR / 'conversations.jsonl'}")
    
    # Summary
    total_time = time.time() - start_time
    print("\n" + "=" * 60)
    print("DONE")
    print("=" * 60)
    print(f"Total time: {total_time/60:.1f} minutes")
    print(f"\nOutputs in {DATA_DIR}:")
    print(f"  - embeddings.npy       ({embeddings.nbytes / 1024 / 1024:.1f}MB)")
    print(f"  - umap_2d.jsonl")
    print(f"  - clusters.jsonl       ({n_clusters} clusters)")
    print(f"  - neighbors.jsonl      (k={K_NEIGHBORS})")
    print(f"  - conversations.jsonl  (combined for viz)")


if __name__ == "__main__":
    main()
