#!/usr/bin/env python3
"""
Score Notion documents against current heuristics and show mixed sample.

Usage:
  python scripts/score_and_sample.py              # Show sample
  python scripts/score_and_sample.py --stats      # Show distribution stats
  python scripts/score_and_sample.py --top 20     # Show top N
"""

import json
import re
import yaml
import argparse
from pathlib import Path
from dataclasses import dataclass

DATA_FILE = Path("/app/data/notion_features.jsonl")
HEURISTICS_FILE = Path("/app/scripts/heuristics.yaml")
FEEDBACK_FILE = Path("/app/data/feedback.jsonl")


@dataclass
class ScoredDoc:
    doc: dict
    score: float
    reasons: list[str]


def load_docs() -> list[dict]:
    docs = []
    with open(DATA_FILE) as f:
        for line in f:
            if line.strip():
                docs.append(json.loads(line))
    return docs


def load_heuristics() -> dict:
    with open(HEURISTICS_FILE) as f:
        return yaml.safe_load(f)


def score_document(doc: dict, h: dict) -> ScoredDoc:
    """Score a single document against heuristics."""
    score = 0.0
    reasons = []
    weights = h.get('weights', {})
    filters = h.get('filters', {})
    
    # Check hard filters first
    if doc['word_count'] < filters.get('min_word_count', 0):
        return ScoredDoc(doc, -100, ["below_min_words"])
    
    for folder in filters.get('exclude_folders', []):
        if folder.lower() in doc.get('folder_path', '').lower():
            return ScoredDoc(doc, -100, [f"excluded_folder:{folder}"])
    
    # Word count bonuses
    if doc['word_count'] >= 100:
        score += weights.get('word_count_min_100', 0)
        reasons.append("100+ words")
    if doc['word_count'] >= 300:
        score += weights.get('word_count_min_300', 0)
        reasons.append("300+ words")
    
    # Boolean features
    if doc.get('has_code'):
        score += weights.get('has_code', 0)
        reasons.append("has_code")
    if doc.get('has_todos'):
        score += weights.get('has_todos', 0)
        reasons.append("has_todos")
    if doc.get('has_links'):
        score += weights.get('has_links', 0)
        reasons.append("has_links")
    
    # Title patterns
    title = doc.get('title', '')
    for tp in weights.get('title_patterns', []):
        if re.search(tp['pattern'], title):
            score += tp['weight']
            reasons.append(f"title_match:{tp['pattern'][:20]}")
    
    # Idea keywords (check title + preview)
    full_text = f"{title} {doc.get('preview', '')}"
    for ik in weights.get('idea_keywords', []):
        if re.search(ik['pattern'], full_text):
            score += ik['weight']
            reasons.append(f"idea_kw:{ik['pattern'][:20]}")
    
    # Folder patterns
    folder = doc.get('folder_path', '')
    for fp in weights.get('folder_patterns', []):
        if re.search(fp['pattern'], folder):
            score += fp['weight']
            reasons.append(f"folder_match:{fp['pattern'][:20]}")
    
    # Negative patterns (check title + preview)
    text = f"{title} {doc.get('preview', '')}"
    for np in weights.get('negative_patterns', []):
        if re.search(np['pattern'], text):
            score += np['weight']  # weight is negative
            reasons.append(f"negative_match:{np['pattern'][:20]}")
    
    return ScoredDoc(doc, score, reasons)


def get_mixed_sample(scored: list[ScoredDoc], batch_size: int = 10) -> list[ScoredDoc]:
    """Get mixed sample: top scores, borderline, and random outliers."""
    # Remove filtered out docs
    valid = [s for s in scored if s.score > -100]
    valid.sort(key=lambda x: x.score, reverse=True)
    
    if len(valid) <= batch_size:
        return valid
    
    sample = []
    
    # Top 4 (high confidence hits)
    sample.extend(valid[:4])
    
    # Borderline 3 (near median score)
    mid = len(valid) // 2
    sample.extend(valid[mid-1:mid+2])
    
    # Random 3 outliers (from bottom half, not filtered)
    import random
    bottom_half = valid[mid:]
    random.seed(42)  # Reproducible for now
    outliers = random.sample(bottom_half, min(3, len(bottom_half)))
    sample.extend(outliers)
    
    return sample[:batch_size]


def format_doc(s: ScoredDoc, idx: int) -> str:
    """Format a scored doc for display."""
    d = s.doc
    lines = [
        f"",
        f"{'='*60}",
        f"[{idx}] SCORE: {s.score:.1f}  |  {d['title']}",
        f"{'='*60}",
        f"Path: {d['path']}",
        f"Words: {d['word_count']} | Type: {d['file_type']} | Workspace: {d['workspace'][:20]}",
        f"Reasons: {', '.join(s.reasons[:5])}",
        f"",
        f"--- Preview ---",
        d.get('preview', '')[:400],
        f"",
    ]
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--stats', action='store_true', help='Show score distribution')
    parser.add_argument('--top', type=int, default=0, help='Show top N instead of mixed sample')
    parser.add_argument('--seed', type=int, default=42, help='Random seed for sampling')
    args = parser.parse_args()
    
    import random
    random.seed(args.seed)
    
    docs = load_docs()
    h = load_heuristics()
    
    print(f"Loaded {len(docs)} documents")
    print(f"Heuristics version: {h.get('version', '?')}")
    print(f"Description: {h.get('description', 'N/A')}")
    
    scored = [score_document(d, h) for d in docs]
    valid = [s for s in scored if s.score > -100]
    
    print(f"\nAfter filters: {len(valid)} documents")
    
    if args.stats:
        scores = sorted([s.score for s in valid])
        print("\n" + "="*40)
        print("SCORE DISTRIBUTION")
        print("="*40)
        print(f"Min: {scores[0]:.1f}")
        print(f"P25: {scores[len(scores)//4]:.1f}")
        print(f"P50: {scores[len(scores)//2]:.1f}")
        print(f"P75: {scores[3*len(scores)//4]:.1f}")
        print(f"Max: {scores[-1]:.1f}")
        
        # Histogram
        print("\nHistogram:")
        buckets = {}
        for s in scores:
            b = int(s)
            buckets[b] = buckets.get(b, 0) + 1
        for b in sorted(buckets.keys()):
            bar = '#' * min(buckets[b], 50)
            print(f"  {b:3d}: {bar} ({buckets[b]})")
        return
    
    if args.top > 0:
        valid.sort(key=lambda x: x.score, reverse=True)
        sample = valid[:args.top]
        print(f"\n📋 TOP {args.top} SCORING DOCUMENTS")
    else:
        sample = get_mixed_sample(valid, h.get('sampling', {}).get('batch_size', 10))
        print(f"\n📋 MIXED SAMPLE (4 top + 3 borderline + 3 outliers)")
    
    for i, s in enumerate(sample, 1):
        print(format_doc(s, i))
    
    print("\n" + "="*60)
    print("FEEDBACK INSTRUCTIONS")
    print("="*60)
    print("""
For each document, tell me:
- ✅ YES: "This IS a project idea because..."
- ❌ NO: "This is NOT a project idea because..."
- 🤔 MAYBE: "This could be interesting if..."

Example feedback format:
  [1] YES - it's describing a tool idea with code
  [4] NO - just expense tracking, not a project
  [7] MAYBE - has seeds of an idea but needs more context
""")


if __name__ == "__main__":
    main()
