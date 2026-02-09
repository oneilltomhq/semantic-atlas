#!/usr/bin/env python3
"""
Benchmark embedding models on a sample of conversation cards.
"""

import json
import time
from pathlib import Path

MAX_CHARS = 2000
SAMPLE_SIZE = 100

def load_sample_cards(path: Path, n: int = SAMPLE_SIZE):
    cards = []
    with open(path) as f:
        for i, line in enumerate(f):
            if i >= n:
                break
            if line.strip():
                cards.append(json.loads(line))
    return cards

def truncate_text(text: str, max_chars: int = MAX_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + "..."

def benchmark_model(model_name: str, texts: list[str]):
    from sentence_transformers import SentenceTransformer
    
    print(f"\n{'='*60}")
    print(f"Model: {model_name}")
    print(f"{'='*60}")
    
    # Load model
    print("Loading model...")
    load_start = time.time()
    model = SentenceTransformer(model_name, trust_remote_code=True)
    load_time = time.time() - load_start
    print(f"  Load time: {load_time:.1f}s")
    
    # Get embedding dimension
    test_emb = model.encode(["test"])
    dim = test_emb.shape[1]
    print(f"  Embedding dim: {dim}")
    
    # Encode sample
    print(f"Encoding {len(texts)} texts...")
    encode_start = time.time()
    embeddings = model.encode(texts, show_progress_bar=True)
    encode_time = time.time() - encode_start
    
    per_text = encode_time / len(texts)
    est_5k = per_text * 5155
    
    print(f"  Encode time: {encode_time:.1f}s ({per_text*1000:.1f}ms per text)")
    print(f"  Estimated for 5,155 cards: {est_5k/60:.1f} minutes")
    print(f"  Memory: {embeddings.nbytes / 1024 / 1024:.1f}MB for {len(texts)} embeddings")
    print(f"  Est. memory for 5k: {(embeddings.nbytes / len(texts) * 5155) / 1024 / 1024:.1f}MB")
    
    return {
        "model": model_name,
        "dim": dim,
        "load_time_s": load_time,
        "encode_time_s": encode_time,
        "per_text_ms": per_text * 1000,
        "est_5k_minutes": est_5k / 60,
    }

def main():
    data_dir = Path("/app/data")
    cards = load_sample_cards(data_dir / "cards.jsonl", SAMPLE_SIZE)
    texts = [truncate_text(c["card_text"]) for c in cards]
    
    print(f"Loaded {len(cards)} sample cards")
    print(f"Text lengths: min={min(len(t) for t in texts)}, max={max(len(t) for t in texts)}, avg={sum(len(t) for t in texts)//len(texts)}")
    
    models = [
        "sentence-transformers/all-MiniLM-L6-v2",
        "nomic-ai/nomic-embed-text-v1.5",
        "nomic-ai/nomic-embed-text-v2-moe",
        "BAAI/bge-small-en-v1.5",
    ]
    
    results = []
    for model_name in models:
        try:
            result = benchmark_model(model_name, texts)
            results.append(result)
        except Exception as e:
            print(f"\n❌ Failed to benchmark {model_name}: {e}")
    
    # Summary
    print("\n" + "="*60)
    print("SUMMARY")
    print("="*60)
    print(f"{'Model':<45} {'Dim':>5} {'Est 5k':>10}")
    print("-"*60)
    for r in results:
        model_short = r["model"].split("/")[-1]
        print(f"{model_short:<45} {r['dim']:>5} {r['est_5k_minutes']:>8.1f}min")

if __name__ == "__main__":
    main()
