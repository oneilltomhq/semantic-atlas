#!/usr/bin/env python3
"""
BERTopic hierarchical clustering with slider support.

Improved version with:
  - Outlier reassignment to reduce unclustered points
  - Better vectorizer with stopwords + ngrams
  - KeyBERTInspired representation for cleaner labels
  - Parent labels derived from child topics (not degraded merged keywords)

Reuses existing embeddings.npy, generates:
  - topic_levels.json: topic assignments at multiple granularities
  - topic_labels.json: labels per topic per level
  - umap_3d.jsonl: 3D coordinates for Three.js visualization

Usage:
  python scripts/bertopic_hierarchy.py
  python scripts/bertopic_hierarchy.py --umap-neighbors 50  # experiment with UMAP
"""

import json
import time
import os
import argparse
import numpy as np
from pathlib import Path
from copy import deepcopy
from collections import defaultdict

from bertopic import BERTopic
from bertopic.representation import MaximalMarginalRelevance
from bertopic.vectorizers import ClassTfidfTransformer
from sklearn.feature_extraction.text import CountVectorizer
from umap import UMAP
import hdbscan

# Repo-relative path (override with env var). No more hardcoded /app/... .
REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))

# Slider levels to precompute (number of topics)
SLIDER_LEVELS = [10, 15, 20, 30, 50, 75, 100]

# Domain-specific stopwords (code tokens that appear everywhere)
DOMAIN_STOPWORDS = [
    # JavaScript/TypeScript
    "const", "let", "var", "function", "return", "import", "export", "from",
    "async", "await", "new", "this", "true", "false", "null", "undefined",
    "if", "else", "for", "while", "class", "extends", "constructor",
    # HTML/CSS
    "div", "span", "style", "width", "height", "margin", "padding",
    "display", "flex", "grid", "color", "background", "border",
    # Common generic
    "type", "name", "value", "data", "error", "message", "result",
    "get", "set", "add", "remove", "update", "create", "delete",
    "id", "key", "index", "item", "list", "array", "object",
    # Misc noise
    "using", "like", "would", "could", "also", "just", "want",
    "need", "make", "use", "see", "try", "know", "think",
]


def load_cards(path: Path) -> tuple[list[str], list[str]]:
    """Load cards, return (ids, texts) in order."""
    ids = []
    texts = []
    with open(path) as f:
        for line in f:
            if line.strip():
                rec = json.loads(line)
                ids.append(rec["id"])
                texts.append(rec["card_text"])
    return ids, texts


def save_jsonl(path: Path, records: list[dict]):
    with open(path, "w") as f:
        for r in records:
            f.write(json.dumps(r) + "\n")


def get_topic_label(topic_model, topic_id: int, max_words: int = 3) -> str:
    """Extract a clean label from topic keywords."""
    if topic_id == -1:
        return "Unclustered"
    topic_words = topic_model.get_topic(topic_id)
    if topic_words:
        words = [w for w, _ in topic_words[:max_words]]
        return " ".join(words)
    return f"Topic {topic_id}"


def build_parent_labels_from_children(
    parent_assignments: list[int],
    child_assignments: list[int],
    child_labels: dict[int, str],
    max_children: int = 3,
) -> dict[int, str]:
    """
    Build parent topic labels by combining top child topic labels.
    This prevents label degradation when topics are merged.
    """
    # Map parent topic -> list of (child_topic, count)
    parent_to_children = defaultdict(lambda: defaultdict(int))
    
    for parent_t, child_t in zip(parent_assignments, child_assignments):
        if child_t != -1:  # Don't count outliers as children
            parent_to_children[parent_t][child_t] += 1
    
    parent_labels = {}
    for parent_t, child_counts in parent_to_children.items():
        if parent_t == -1:
            parent_labels[-1] = "Unclustered"
            continue
        
        # Sort children by count (most docs first)
        sorted_children = sorted(child_counts.items(), key=lambda x: -x[1])
        top_children = sorted_children[:max_children]
        
        # Build label from child labels
        child_label_parts = []
        for child_t, _ in top_children:
            if child_t in child_labels and child_labels[child_t] != "Unclustered":
                child_label_parts.append(child_labels[child_t])
        
        if child_label_parts:
            # Use first child's label, or combine if very different
            parent_labels[parent_t] = child_label_parts[0]
        else:
            parent_labels[parent_t] = f"Topic {parent_t}"
    
    # Ensure outliers label exists
    if -1 not in parent_labels:
        parent_labels[-1] = "Unclustered"
    
    return parent_labels


def main():
    parser = argparse.ArgumentParser(description="BERTopic hierarchical clustering")
    parser.add_argument(
        "--umap-dim", type=int, default=10,
        help="UMAP dimensions for clustering (default: 10)"
    )
    parser.add_argument(
        "--umap-neighbors", type=int, default=30,
        help="UMAP n_neighbors - higher = more global structure (default: 30)"
    )
    parser.add_argument(
        "--min-cluster-size", type=int, default=15,
        help="HDBSCAN min_cluster_size (default: 15)"
    )
    parser.add_argument(
        "--outlier-threshold", type=float, default=0.1,
        help="Threshold for outlier reassignment - lower = more aggressive (default: 0.1)"
    )
    parser.add_argument(
        "--levels", type=str, default=",".join(map(str, SLIDER_LEVELS)),
        help="Comma-separated slider levels (default: 10,15,20,30,50,75,100)"
    )
    parser.add_argument(
        "--no-reassign", action="store_true",
        help="Skip outlier reassignment"
    )
    args = parser.parse_args()
    
    slider_levels = [int(x) for x in args.levels.split(",")]
    
    start_time = time.time()
    
    # 1. Load data
    print("=" * 60)
    print("STEP 1: Loading data")
    print("=" * 60)
    # Use v2 data if available, else fall back to v1
    cards_path = DATA_DIR / "cards_v2.jsonl"
    embeddings_path = DATA_DIR / "embeddings_v2.npy"
    if not cards_path.exists():
        cards_path = DATA_DIR / "cards.jsonl"
        embeddings_path = DATA_DIR / "embeddings.npy"
        print("Using v1 data")
    else:
        print("Using v2 data (improved embeddings)")
    
    ids, texts = load_cards(cards_path)
    embeddings = np.load(embeddings_path)
    print(f"Loaded {len(ids)} documents")
    print(f"Embeddings shape: {embeddings.shape}")
    
    # Normalize embeddings for better cosine similarity behavior
    print("Normalizing embeddings (L2)...")
    embeddings = embeddings / np.linalg.norm(embeddings, axis=1, keepdims=True)
    
    # 2. UMAP for clustering (higher-D for better semantics)
    print("\n" + "=" * 60)
    print(f"STEP 2: UMAP to {args.umap_dim}D for clustering (n_neighbors={args.umap_neighbors})")
    print("=" * 60)
    umap_cluster = UMAP(
        n_neighbors=args.umap_neighbors,
        n_components=args.umap_dim,
        min_dist=0.05,  # Slightly higher than 0 for stability
        metric="cosine",
        random_state=42,
    )
    
    # 3. UMAP for 3D visualization (separate projection)
    print("\n" + "=" * 60)
    print("STEP 3: UMAP to 3D for visualization")
    print("=" * 60)
    umap_start = time.time()
    umap_viz = UMAP(
        n_neighbors=30,
        n_components=3,
        min_dist=0.1,
        metric="cosine",
        random_state=42,
    )
    coords_3d = umap_viz.fit_transform(embeddings)
    print(f"3D UMAP took {time.time() - umap_start:.1f}s")
    
    # Save 3D coordinates
    umap_3d_records = [
        {
            "id": ids[i],
            "x": float(coords_3d[i, 0]),
            "y": float(coords_3d[i, 1]),
            "z": float(coords_3d[i, 2]),
        }
        for i in range(len(ids))
    ]
    save_jsonl(DATA_DIR / "umap_3d.jsonl", umap_3d_records)
    print(f"Saved 3D coordinates to {DATA_DIR / 'umap_3d.jsonl'}")
    
    # 4. Set up improved vectorizer and representation
    print("\n" + "=" * 60)
    print("STEP 4: Setting up vectorizer and representation models")
    print("=" * 60)
    
    # Combine English stopwords with domain-specific ones
    from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
    all_stopwords = list(ENGLISH_STOP_WORDS) + DOMAIN_STOPWORDS
    
    vectorizer_model = CountVectorizer(
        stop_words=all_stopwords,
        ngram_range=(1, 2),  # Unigrams and bigrams
        min_df=3,            # Must appear in at least 3 docs
        max_df=0.5,          # Can't appear in more than 50% of docs
    )
    
    ctfidf_model = ClassTfidfTransformer(
        reduce_frequent_words=True,  # Further reduce common words
    )
    
    # MaximalMarginalRelevance diversifies keywords (doesn't need embedding model)
    representation_model = MaximalMarginalRelevance(diversity=0.3)
    
    print(f"Stopwords: {len(all_stopwords)} total")
    print("Using MaximalMarginalRelevance representation model")
    
    # 5. Fit BERTopic
    print("\n" + "=" * 60)
    print("STEP 5: Fitting BERTopic")
    print("=" * 60)
    
    hdbscan_model = hdbscan.HDBSCAN(
        min_cluster_size=args.min_cluster_size,
        min_samples=3,  # More permissive than default 5
        metric="euclidean",
        cluster_selection_method="eom",
        cluster_selection_epsilon=0.05,  # Slightly expand clusters
        prediction_data=True,
    )
    
    topic_model = BERTopic(
        embedding_model=None,  # Don't re-embed, we pass embeddings
        umap_model=umap_cluster,
        hdbscan_model=hdbscan_model,
        vectorizer_model=vectorizer_model,
        ctfidf_model=ctfidf_model,
        representation_model=representation_model,
        calculate_probabilities=False,
        verbose=True,
    )
    
    bert_start = time.time()
    topics, _ = topic_model.fit_transform(texts, embeddings=embeddings)
    print(f"BERTopic fitting took {time.time() - bert_start:.1f}s")
    
    n_topics = len(set(topics)) - (1 if -1 in topics else 0)
    n_outliers = sum(1 for t in topics if t == -1)
    print(f"Found {n_topics} topics, {n_outliers} outliers ({100*n_outliers/len(topics):.1f}%)")
    
    # 6. Reassign outliers
    if not args.no_reassign and n_outliers > 0:
        print("\n" + "=" * 60)
        print("STEP 6: Reassigning outliers")
        print("=" * 60)
        
        reassign_start = time.time()
        
        # Try different strategies based on what's available
        try:
            # Strategy: embeddings - assign based on embedding similarity
            new_topics = topic_model.reduce_outliers(
                texts, 
                topics, 
                strategy="embeddings",
                embeddings=embeddings,
                threshold=args.outlier_threshold,
            )
        except Exception as e:
            print(f"Embeddings strategy failed ({e}), trying c-tf-idf...")
            try:
                new_topics = topic_model.reduce_outliers(
                    texts, 
                    topics, 
                    strategy="c-tf-idf",
                    threshold=args.outlier_threshold,
                )
            except Exception as e2:
                print(f"c-tf-idf strategy also failed ({e2}), skipping reassignment")
                new_topics = topics
        
        n_reassigned = sum(1 for old, new in zip(topics, new_topics) if old == -1 and new != -1)
        n_outliers_after = sum(1 for t in new_topics if t == -1)
        
        print(f"Reassigned {n_reassigned} outliers")
        print(f"Outliers: {n_outliers} -> {n_outliers_after} ({100*n_outliers_after/len(topics):.1f}%)")
        print(f"Reassignment took {time.time() - reassign_start:.1f}s")
        
        # Update the model with new topic assignments
        topic_model.update_topics(texts, topics=new_topics)
        topics = new_topics
        
        print(f"Outlier reassignment took {time.time() - reassign_start:.1f}s")
    else:
        print("\n(Skipping outlier reassignment)")
    
    # 7. Generate slider levels with improved labeling
    print("\n" + "=" * 60)
    print("STEP 7: Generating slider levels")
    print("=" * 60)
    
    # Store leaf level (full granularity)
    leaf_topics = [int(t) for t in topics]
    
    assignments_by_level = {"leaf": leaf_topics}
    labels_by_level = {}
    
    # Get leaf level labels (these should be good with KeyBERTInspired)
    leaf_labels = {}
    topic_info = topic_model.get_topic_info()
    for _, row in topic_info.iterrows():
        topic_id = row["Topic"]
        leaf_labels[int(topic_id)] = get_topic_label(topic_model, topic_id, max_words=3)
    labels_by_level["leaf"] = leaf_labels
    
    print(f"Leaf level: {n_topics} topics")
    
    # Generate reduced levels - use child labels for parent naming
    prev_level_key = "leaf"
    prev_assignments = leaf_topics
    prev_labels = leaf_labels
    
    for nr_topics in sorted(slider_levels, reverse=True):
        if nr_topics >= n_topics:
            print(f"Skipping level {nr_topics} (>= leaf count {n_topics})")
            continue
            
        print(f"Reducing to {nr_topics} topics...")
        tm_copy = deepcopy(topic_model)
        tm_copy.reduce_topics(texts, nr_topics=nr_topics)
        
        reduced_topics = [int(t) for t in tm_copy.topics_]
        assignments_by_level[str(nr_topics)] = reduced_topics
        
        # Build labels from child topics instead of merged c-TF-IDF
        level_labels = build_parent_labels_from_children(
            parent_assignments=reduced_topics,
            child_assignments=prev_assignments,
            child_labels=prev_labels,
            max_children=3,
        )
        labels_by_level[str(nr_topics)] = level_labels
        
        # Also get the c-TF-IDF labels for comparison/fallback
        ctfidf_labels = {}
        for _, row in tm_copy.get_topic_info().iterrows():
            topic_id = row["Topic"]
            ctfidf_labels[int(topic_id)] = get_topic_label(tm_copy, topic_id, max_words=3)
        
        # Log some examples
        actual_topics = len([t for t in set(reduced_topics) if t != -1])
        print(f"  -> {actual_topics} actual topics")
        
        # Update for next iteration
        prev_level_key = str(nr_topics)
        prev_assignments = reduced_topics
        prev_labels = level_labels
    
    # 8. Save outputs
    print("\n" + "=" * 60)
    print("STEP 8: Saving outputs")
    print("=" * 60)
    
    # Topic levels (assignments per document per level)
    topic_levels = {
        "ids": ids,
        "levels": assignments_by_level,
        "level_order": ["leaf"] + [str(l) for l in sorted(slider_levels, reverse=True) if l < n_topics],
    }
    with open(DATA_DIR / "topic_levels.json", "w") as f:
        json.dump(topic_levels, f)
    print(f"Saved topic levels to {DATA_DIR / 'topic_levels.json'}")
    
    # Topic labels
    with open(DATA_DIR / "topic_labels.json", "w") as f:
        json.dump(labels_by_level, f, indent=2)
    print(f"Saved topic labels to {DATA_DIR / 'topic_labels.json'}")
    
    # Also save the hierarchy visualization data (for debugging/exploration)
    try:
        hier_fig = topic_model.visualize_hierarchy()
        hier_fig.write_html(DATA_DIR / "topic_hierarchy.html")
        print(f"Saved hierarchy visualization to {DATA_DIR / 'topic_hierarchy.html'}")
    except Exception as e:
        print(f"Could not save hierarchy viz: {e}")
    
    # Summary
    total_time = time.time() - start_time
    print("\n" + "=" * 60)
    print("DONE")
    print("=" * 60)
    print(f"Total time: {total_time/60:.1f} minutes")
    print(f"\nOutputs:")
    print(f"  - umap_3d.jsonl        (3D viz coordinates)")
    print(f"  - topic_levels.json    (assignments per slider level)")
    print(f"  - topic_labels.json    (labels per topic per level)")
    print(f"  - topic_hierarchy.html (interactive hierarchy viz)")
    print(f"\nSlider levels available: {topic_levels['level_order']}")
    
    # Print sample labels at different levels
    print("\n" + "=" * 60)
    print("SAMPLE LABELS BY LEVEL")
    print("=" * 60)
    for level_key in topic_levels["level_order"][:4]:  # Show first 4 levels
        labels = labels_by_level.get(level_key, {})
        # Sort by topic ID, skip -1
        sorted_labels = sorted(
            [(k, v) for k, v in labels.items() if k != -1],
            key=lambda x: x[0]
        )[:5]  # Top 5
        print(f"\n{level_key}: {len([k for k in labels if k != -1])} topics")
        for tid, label in sorted_labels:
            print(f"  {tid}: {label}")


if __name__ == "__main__":
    main()
