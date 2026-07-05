#!/usr/bin/env python3
"""
Rebuild the coarse hierarchy levels of topic_levels.json SPATIALLY.

BERTopic's reduce_topics merges leaf topics by c-TF-IDF similarity with no
regard for the UMAP 3D layout, which produced broad "regions" whose members
sit at opposite ends of the map (e.g. a level-20 topic that is "JavaScript
String Functions" + "Milk Cream Coffee Exploration", centroids 7.1 apart on
a map whose mean leaf-pair distance is 3.6). On an atlas, a region must be
contiguous — so coarse levels are instead built by Ward-style agglomerative
clustering of the leaf-topic centroids in UMAP 3D space, weighted by size.

Leaf assignments are untouched; only the coarse levels listed in
topic_levels.json's level_order (everything except "leaf") are rewritten.
Coarse entries in topic_labels.json are re-seeded with the dominant leaf
child's label as a placeholder — run llm_topic_labels.py afterwards for real
region names.

Usage:
  python3 scripts/spatial_hierarchy.py          # rewrites both JSONs in place
"""

import json
import math
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))


def ward_agglomerate(centroids: dict[int, tuple], sizes: dict[int, int],
                     targets: list[int]) -> dict[int, dict[int, int]]:
    """Merge leaf topics bottom-up; snapshot leaf->cluster maps at each target.

    Ward criterion on size-weighted centroids: merge the pair minimizing
    ||c1-c2||^2 * n1*n2/(n1+n2), keeping compact, balanced, contiguous regions.
    """
    clusters = {t: {"members": [t], "n": sizes[t], "c": list(centroids[t])}
                for t in centroids}
    snapshots = {}
    want = sorted(targets, reverse=True)  # e.g. 75, 50, 30, 20, 15, 10

    while want:
        if len(clusters) == want[0]:
            snap = {}
            # stable ids: rank clusters by size, biggest = 0
            ranked = sorted(clusters.values(), key=lambda cl: -cl["n"])
            for new_id, cl in enumerate(ranked):
                for leaf in cl["members"]:
                    snap[leaf] = new_id
            snapshots[want.pop(0)] = snap
            continue
        if len(clusters) < want[0]:  # fewer leaves than target: skip level
            want.pop(0)
            continue

        keys = list(clusters)
        best, best_pair = None, None
        for i in range(len(keys)):
            a = clusters[keys[i]]
            for j in range(i + 1, len(keys)):
                b = clusters[keys[j]]
                d2 = sum((x - y) ** 2 for x, y in zip(a["c"], b["c"]))
                cost = d2 * a["n"] * b["n"] / (a["n"] + b["n"])
                if best is None or cost < best:
                    best, best_pair = cost, (keys[i], keys[j])
        ka, kb = best_pair
        a, b = clusters[ka], clusters.pop(kb)
        n = a["n"] + b["n"]
        a["c"] = [(a["c"][k] * a["n"] + b["c"][k] * b["n"]) / n for k in range(3)]
        a["n"] = n
        a["members"] += b["members"]

    return snapshots


def main():
    levels = json.loads((DATA_DIR / "topic_levels.json").read_text())
    labels = json.loads((DATA_DIR / "topic_labels.json").read_text())

    pos = {}
    with open(DATA_DIR / "umap_3d.jsonl") as f:
        for line in f:
            d = json.loads(line)
            pos[d["id"]] = (d["x"], d["y"], d["z"])

    ids = levels["ids"]
    leaf = levels["levels"]["leaf"]

    sums = defaultdict(lambda: [0.0, 0.0, 0.0])
    sizes = Counter()
    for doc_id, t in zip(ids, leaf):
        if t == -1 or doc_id not in pos:
            continue
        p = pos[doc_id]
        s = sums[t]
        s[0] += p[0]; s[1] += p[1]; s[2] += p[2]
        sizes[t] += 1
    centroids = {t: (s[0] / sizes[t], s[1] / sizes[t], s[2] / sizes[t])
                 for t, s in sums.items()}

    coarse_levels = [lv for lv in levels["level_order"] if lv != "leaf"]
    targets = [int(lv) for lv in coarse_levels]
    print(f"{len(centroids)} leaf topics -> spatial levels {sorted(targets)}",
          file=sys.stderr)

    snapshots = ward_agglomerate(centroids, sizes, targets)

    for lv in coarse_levels:
        target = int(lv)
        if target not in snapshots:
            print(f"[{lv}] skipped (fewer leaf topics than target)", file=sys.stderr)
            continue
        leaf_to_cluster = snapshots[target]
        levels["levels"][lv] = [
            -1 if t == -1 else leaf_to_cluster[t] for t in leaf
        ]
        # Re-seed labels: placeholder = dominant leaf child's label.
        dominant = defaultdict(Counter)
        for t, doc_count in sizes.items():
            dominant[leaf_to_cluster[t]][t] += doc_count
        labels[lv] = {"-1": "Unclustered"}
        for cluster_id, leaves in dominant.items():
            top_leaf = leaves.most_common(1)[0][0]
            labels[lv][str(cluster_id)] = labels["leaf"].get(
                str(top_leaf), f"Topic {cluster_id}")
        print(f"[{lv}] rebuilt: {len(dominant)} spatial regions", file=sys.stderr)

    (DATA_DIR / "topic_levels.json").write_text(json.dumps(levels))
    (DATA_DIR / "topic_labels.json").write_text(json.dumps(labels, indent=2))
    print("✓ Wrote topic_levels.json and topic_labels.json (placeholder labels; "
          "run llm_topic_labels.py next)")


if __name__ == "__main__":
    main()
