#!/usr/bin/env python3
"""
Rewrite topic_labels.json with hierarchy-aware LLM-generated labels.

Levels are processed finest-first. Leaf topics keep their existing labels by
default (title-sampled, already good). Every coarser topic is named from its
CHILDREN: the child labels + doc counts from the next-finer level, plus a
title sample stratified round-robin across children so the largest subtopic
cannot dominate the prompt — that domination is exactly what produced
promoted-subtopic names like "Chord Minor Chords Cluster" at the 10-level.

Broad levels (10/15/20) are map regions: they get 1-3 word category names and
a stronger model. Mid levels (30/50/75) get 2-4 word labels. Duplicate labels
within a level are retried once with the taken names excluded.

Auth (checked in order, stdlib HTTP only — no SDK needed):
  OPENROUTER_API_KEY   -> https://openrouter.ai/api/v1
  OPENAI_API_KEY       -> https://api.openai.com/v1 (or OPENAI_BASE_URL)

Models:
  LLM_LABEL_MODEL        mid/leaf levels (default openai/gpt-4o-mini)
  LLM_LABEL_MODEL_BROAD  levels 10/15/20 (default anthropic/claude-sonnet-4.5;
                         only ~45 calls, so quality > cost here)

Usage:
  uv run python scripts/llm_topic_labels.py            # relabel non-leaf levels
  uv run python scripts/llm_topic_labels.py --all      # relabel leaf too
"""

import json
import os
import sys
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))

MAX_TITLES = 24
MAX_CHILDREN_SHOWN = 20
WORKERS = 8
BROAD_LEVELS = {"10", "15", "20"}


def load_dotenv(path: Path = REPO_ROOT / ".env") -> None:
    """Minimal .env reader (KEY=value lines); real env vars win."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def resolve_api() -> tuple[str, str]:
    """Return (endpoint, api_key)."""
    if os.getenv("OPENROUTER_API_KEY"):
        return (
            "https://openrouter.ai/api/v1/chat/completions",
            os.environ["OPENROUTER_API_KEY"],
        )
    if os.getenv("OPENAI_API_KEY"):
        base = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        return (f"{base}/chat/completions", os.environ["OPENAI_API_KEY"])
    sys.exit("Set OPENROUTER_API_KEY (or OPENAI_API_KEY) to generate labels.")


def model_for(level: str) -> str:
    if level in BROAD_LEVELS:
        return os.environ.get("LLM_LABEL_MODEL_BROAD", "anthropic/claude-sonnet-4.5")
    return os.environ.get("LLM_LABEL_MODEL", "openai/gpt-4o-mini")


def ask(endpoint: str, key: str, model: str, prompt: str) -> str:
    body = json.dumps({
        "model": model,
        "max_tokens": 30,
        "messages": [{"role": "user", "content": prompt}],
    }).encode()
    req = urllib.request.Request(endpoint, data=body, headers={
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    })
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)
    label = data["choices"][0]["message"]["content"].strip().strip('"').strip("*")
    return label.splitlines()[0].strip() if label else label


def stratified_titles(children_titles: dict[int, list[str]]) -> list[str]:
    """Round-robin across children (largest first) so no subtopic dominates."""
    queues = [list(t) for _, t in sorted(
        children_titles.items(), key=lambda kv: -len(kv[1]))]
    out = []
    i = 0
    while len(out) < MAX_TITLES and any(queues):
        q = queues[i % len(queues)]
        if q:
            out.append(q.pop(0))
        i += 1
    return out


def leaf_prompt(titles: list[str], keywords: str) -> str:
    titles_text = "\n".join(f"- {t}" for t in titles[:MAX_TITLES])
    return f"""These conversation titles belong to one topic cluster (keywords: {keywords}).

{titles_text}

Reply with ONLY a 2-4 word Title Case label for the cluster. Be specific, never generic like "Various Topics"."""


FORBIDDEN_WORDS = (
    "Technical, Technology, Tech, Problem, Solving, Assistance, Support, "
    "Inquiries, Queries, Knowledge, Solutions, Insights, Various, General, "
    "Everyday, Fundamentals, Miscellaneous, Discussions, Topics, Concepts"
)


def parent_prompt(level: str, child_lines: list[str], titles: list[str]) -> str:
    broad = level in BROAD_LEVELS
    kind = ("1-3 words, like an atlas region or bookstore section name"
            if broad else "2-4 words")
    children_text = "\n".join(child_lines)
    titles_text = "\n".join(f"- {t}" for t in titles)
    return f"""You are naming one region on a map of AI conversation topics. The region contains these specific topics (with conversation counts):

{children_text}

Sample conversation titles drawn from across the whole region:

{titles_text}

Reply with ONLY the region's name: {kind}, Title Case. Rules:
- Concrete, specific words only. FORBIDDEN words: {FORBIDDEN_WORDS}.
- Name the dominant coherent theme; if a few small topics don't fit, ignore them rather than reaching for a vague catch-all.
- Two themes may be joined with "&" (e.g. "Music & Audio")."""


def main():
    load_dotenv()
    endpoint, key = resolve_api()
    relabel_leaf = "--all" in sys.argv

    levels = json.loads((DATA_DIR / "topic_levels.json").read_text())
    labels = json.loads((DATA_DIR / "topic_labels.json").read_text())

    titles_by_id = {}
    with open(DATA_DIR / "cards_v2.jsonl") as f:
        for line in f:
            c = json.loads(line)
            titles_by_id[c["id"]] = c.get("title") or ""

    doc_titles = [titles_by_id.get(i, "") for i in levels["ids"]]
    order = levels["level_order"]  # finest first: leaf, 75, ..., 10

    def label_level(level: str, finer: str | None):
        assignments = levels["levels"][level]
        jobs = []

        if finer is None:  # leaf: title sampling, keyword hint (original scheme)
            by_topic = defaultdict(list)
            for doc_idx, topic in enumerate(assignments):
                if topic != -1 and doc_titles[doc_idx]:
                    by_topic[topic].append(doc_titles[doc_idx])
            for topic, titles in by_topic.items():
                keywords = labels.get(level, {}).get(str(topic), "")
                jobs.append((topic, leaf_prompt(titles, keywords)))
        else:
            # Describe each parent by its LEAF descendants: leaf labels are
            # concrete and stable, so naming mush can't cascade level-to-level.
            leaf_assign = levels["levels"]["leaf"]
            child_docs = defaultdict(lambda: defaultdict(list))  # parent -> leaf -> titles
            child_counts = defaultdict(Counter)
            for doc_idx, parent in enumerate(assignments):
                if parent == -1:
                    continue
                child = leaf_assign[doc_idx]
                child_counts[parent][child] += 1
                if doc_titles[doc_idx]:
                    child_docs[parent][child].append(doc_titles[doc_idx])
            for parent, counts in child_counts.items():
                lines = []
                for child, n in counts.most_common(MAX_CHILDREN_SHOWN):
                    child_label = labels.get("leaf", {}).get(str(child), f"Topic {child}")
                    lines.append(f"- {child_label} ({n})")
                if len(counts) > MAX_CHILDREN_SHOWN:
                    lines.append(f"- … and {len(counts) - MAX_CHILDREN_SHOWN} more sub-topics")
                titles = stratified_titles(child_docs[parent])
                jobs.append((parent, parent_prompt(level, lines, titles)))

        model = model_for(level)
        print(f"[{level}] {len(jobs)} topics via {model}", file=sys.stderr)

        def run(job):
            topic, prompt = job
            try:
                return topic, ask(endpoint, key, model, prompt)
            except Exception as e:  # keep old label on any failure
                print(f"  ! {level}/{topic}: {e}", file=sys.stderr)
                return topic, None

        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            results = dict(pool.map(run, jobs))

        # Dedup within the level: retry duplicates once, excluding taken names.
        prompts = dict(jobs)
        by_label = defaultdict(list)
        for topic, lab in results.items():
            if lab:
                by_label[lab.lower()].append(topic)
        for lab, topics in by_label.items():
            if len(topics) < 2:
                continue
            taken = sorted({l for l in results.values() if l})
            for topic in topics[1:]:
                try:
                    results[topic] = ask(
                        endpoint, key, model,
                        prompts[topic] + "\nThese names are taken by other "
                        "regions, pick something distinct: " + "; ".join(taken))
                    print(f"  deduped {level}/{topic}: {results[topic]}", file=sys.stderr)
                except Exception as e:
                    print(f"  ! dedup {level}/{topic}: {e}", file=sys.stderr)

        for topic, lab in results.items():
            if lab:
                labels.setdefault(level, {})[str(topic)] = lab

    for i, level in enumerate(order):
        finer = order[i - 1] if i > 0 else None
        if finer is None and not relabel_leaf:
            print(f"[{level}] kept existing labels (use --all to relabel)", file=sys.stderr)
            continue
        label_level(level, finer)

    out = DATA_DIR / "topic_labels.json"
    out.write_text(json.dumps(labels, indent=2))
    print(f"✓ Wrote {out}")


if __name__ == "__main__":
    main()
