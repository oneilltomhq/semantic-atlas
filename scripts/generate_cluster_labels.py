#!/usr/bin/env python3
"""
Generate short descriptive labels for HDBSCAN clusters by analyzing conversation titles.
Uses OpenAI batch API or Anthropic API to generate labels.
"""

import json
import os
import sys
from pathlib import Path

# Check for API availability
OPENAI_AVAILABLE = False
ANTHROPIC_AVAILABLE = False

try:
    import openai
    OPENAI_AVAILABLE = bool(os.getenv("OPENAI_API_KEY"))
except ImportError:
    pass

try:
    import anthropic
    ANTHROPIC_AVAILABLE = bool(os.getenv("ANTHROPIC_API_KEY"))
except ImportError:
    pass


def load_clusters(conversations_path: str) -> dict[int, list[str]]:
    """Load conversations and group titles by cluster."""
    clusters: dict[int, list[str]] = {}
    
    with open(conversations_path) as f:
        for line in f:
            rec = json.loads(line)
            cluster_id = rec["cluster"]
            if cluster_id == -1:  # Skip noise
                continue
            if cluster_id not in clusters:
                clusters[cluster_id] = []
            clusters[cluster_id].append(rec["title"])
    
    return clusters


def generate_label_prompt(titles: list[str], max_titles: int = 30) -> str:
    """Create a prompt for generating a cluster label."""
    sample = titles[:max_titles]
    titles_text = "\n".join(f"- {t}" for t in sample)
    
    return f"""Analyze these conversation titles from a single topic cluster and generate a SHORT label (2-3 words max) that captures the common theme.

Titles:
{titles_text}

Requirements:
- Label must be 2-3 words maximum
- Be specific and descriptive (not generic like "Various Topics")
- Use title case
- Focus on the dominant theme

Respond with ONLY the label, nothing else."""


def generate_labels_anthropic(clusters: dict[int, list[str]]) -> dict[int, str]:
    """Generate labels using Anthropic API."""
    import anthropic
    
    client = anthropic.Anthropic()
    labels = {}
    
    for cluster_id, titles in sorted(clusters.items()):
        print(f"Processing cluster {cluster_id} ({len(titles)} titles)...", file=sys.stderr)
        
        prompt = generate_label_prompt(titles)
        
        response = client.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=50,
            messages=[{"role": "user", "content": prompt}]
        )
        
        label = response.content[0].text.strip()
        labels[cluster_id] = label
        print(f"  -> {label}", file=sys.stderr)
    
    return labels


def generate_labels_openai(clusters: dict[int, list[str]]) -> dict[int, str]:
    """Generate labels using OpenAI API."""
    import openai
    
    client = openai.OpenAI()
    labels = {}
    
    for cluster_id, titles in sorted(clusters.items()):
        print(f"Processing cluster {cluster_id} ({len(titles)} titles)...", file=sys.stderr)
        
        prompt = generate_label_prompt(titles)
        
        response = client.chat.completions.create(
            model="gpt-4o-mini",
            max_tokens=50,
            messages=[{"role": "user", "content": prompt}]
        )
        
        label = response.choices[0].message.content.strip()
        labels[cluster_id] = label
        print(f"  -> {label}", file=sys.stderr)
    
    return labels


def generate_labels_heuristic(clusters: dict[int, list[str]]) -> dict[int, str]:
    """Generate labels using improved heuristics."""
    from collections import Counter
    import re
    
    # Common words to filter out
    stopwords = {
        'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
        'of', 'with', 'by', 'from', 'as', 'is', 'was', 'are', 'were', 'been',
        'be', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
        'could', 'should', 'may', 'might', 'must', 'shall', 'can', 'need',
        'it', 'its', 'this', 'that', 'these', 'those', 'i', 'me', 'my',
        'we', 'our', 'you', 'your', 'he', 'she', 'they', 'them', 'their',
        'what', 'which', 'who', 'when', 'where', 'why', 'how', 'all', 'each',
        'new', 'help', 'question', 'chat', 'about', 'using', 'get', 'make',
        'explained', 'explanation', 'guide', 'tips', 'info', 'check', 'find',
        'best', 'good', 'better', 'more', 'most', 'some', 'any', 'other',
    }
    
    # Domain-specific compound terms to detect
    compound_terms = {
        ('fp', 'ts'): 'FP-TS',
        ('task', 'either'): 'TaskEither',
        ('interactive', 'brokers'): 'Interactive Brokers',
        ('spread', 'betting'): 'Spread Betting',
        ('cost', 'basis'): 'Cost Basis',
        ('arch', 'linux'): 'Arch Linux',
        ('git', 'commit'): 'Git Workflow',
        ('git', 'diff'): 'Git Workflow',
    }
    
    labels = {}
    
    for cluster_id, titles in sorted(clusters.items()):
        # Extract words from titles
        all_words = []
        bigrams = []
        
        for title in titles:
            title_words = re.findall(r'[A-Za-z]{2,}', title)
            words_lower = [w.lower() for w in title_words]
            all_words.extend(w for w in words_lower if w not in stopwords and len(w) > 2)
            
            # Extract bigrams
            for i in range(len(words_lower) - 1):
                bigrams.append((words_lower[i], words_lower[i+1]))
        
        # Check for known compound terms
        bigram_counts = Counter(bigrams)
        label = None
        for (w1, w2), compound in compound_terms.items():
            for bigram, count in bigram_counts.most_common(5):
                if w1 in bigram and w2 in bigram:
                    label = compound
                    break
            if label:
                break
        
        if not label:
            # Find most common meaningful words
            word_counts = Counter(all_words)
            top_words = []
            
            for word, count in word_counts.most_common(20):
                if len(word) > 2 and word not in stopwords:
                    top_words.append(word)
                if len(top_words) >= 3:
                    break
            
            # Create label from top 2 words
            if len(top_words) >= 2:
                label = ' '.join(w.title() for w in top_words[:2])
            elif top_words:
                label = top_words[0].title()
            else:
                label = f"Misc {cluster_id}"
        
        labels[cluster_id] = label
        print(f"Cluster {cluster_id} ({len(titles):3d}): {label}", file=sys.stderr)
    
    return labels


def main():
    import argparse
    
    parser = argparse.ArgumentParser(description="Generate cluster labels")
    parser.add_argument(
        "--input", "-i",
        default="data/conversations.jsonl",
        help="Path to conversations.jsonl"
    )
    parser.add_argument(
        "--output", "-o",
        default="data/cluster_labels.json",
        help="Output path for labels JSON"
    )
    parser.add_argument(
        "--provider",
        choices=["anthropic", "openai", "heuristic", "auto"],
        default="auto",
        help="LLM provider to use"
    )
    
    args = parser.parse_args()
    
    # Load clusters
    print(f"Loading clusters from {args.input}...", file=sys.stderr)
    clusters = load_clusters(args.input)
    print(f"Found {len(clusters)} clusters (excluding noise)", file=sys.stderr)
    
    # Choose provider
    provider = args.provider
    if provider == "auto":
        if ANTHROPIC_AVAILABLE:
            provider = "anthropic"
        elif OPENAI_AVAILABLE:
            provider = "openai"
        else:
            provider = "heuristic"
            print("No API keys found, using heuristic labeling", file=sys.stderr)
    
    # Generate labels
    print(f"\nUsing provider: {provider}", file=sys.stderr)
    
    if provider == "anthropic":
        labels = generate_labels_anthropic(clusters)
    elif provider == "openai":
        labels = generate_labels_openai(clusters)
    else:
        labels = generate_labels_heuristic(clusters)
    
    # Save output
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    
    with open(output_path, 'w') as f:
        json.dump(labels, f, indent=2)
    
    print(f"\nSaved {len(labels)} labels to {output_path}", file=sys.stderr)
    
    # Also print to stdout for piping
    print(json.dumps(labels, indent=2))


if __name__ == "__main__":
    main()
