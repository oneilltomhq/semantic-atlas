#!/usr/bin/env python3
"""
Rewrite topic_labels.json with short LLM-generated labels.

Post-processes the BERTopic output the viewer actually reads: for every level
in topic_levels.json, samples conversation titles per topic and asks a model
for a 2-4 word label. Keyword labels are kept as fallback on any API failure.

Auth (checked in order, stdlib HTTP only — no SDK needed):
  OPENROUTER_API_KEY   -> https://openrouter.ai/api/v1 (model: LLM_LABEL_MODEL,
                          default openai/gpt-4o-mini)
  OPENAI_API_KEY       -> https://api.openai.com/v1 (or OPENAI_BASE_URL)

Usage:
  OPENROUTER_API_KEY=sk-or-... uv run python scripts/llm_topic_labels.py
"""

import json
import os
import sys
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))

MAX_TITLES = 30
WORKERS = 8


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


def resolve_api() -> tuple[str, str, str]:
    """Return (endpoint, api_key, model)."""
    if os.getenv("OPENROUTER_API_KEY"):
        return (
            "https://openrouter.ai/api/v1/chat/completions",
            os.environ["OPENROUTER_API_KEY"],
            os.environ.get("LLM_LABEL_MODEL", "openai/gpt-4o-mini"),
        )
    if os.getenv("OPENAI_API_KEY"):
        base = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        return (
            f"{base}/chat/completions",
            os.environ["OPENAI_API_KEY"],
            os.environ.get("LLM_LABEL_MODEL", "gpt-4o-mini"),
        )
    sys.exit("Set OPENROUTER_API_KEY (or OPENAI_API_KEY) to generate labels.")


def ask(endpoint: str, key: str, model: str, prompt: str) -> str:
    body = json.dumps({
        "model": model,
        "max_tokens": 20,
        "messages": [{"role": "user", "content": prompt}],
    }).encode()
    req = urllib.request.Request(endpoint, data=body, headers={
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    })
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)
    return data["choices"][0]["message"]["content"].strip().strip('"')


def label_prompt(titles: list[str], keywords: str) -> str:
    titles_text = "\n".join(f"- {t}" for t in titles[:MAX_TITLES])
    return f"""These conversation titles belong to one topic cluster (keywords: {keywords}).

{titles_text}

Reply with ONLY a 2-4 word Title Case label for the cluster. Be specific, never generic like "Various Topics"."""


def main():
    load_dotenv()
    endpoint, key, model = resolve_api()

    levels = json.loads((DATA_DIR / "topic_levels.json").read_text())
    labels = json.loads((DATA_DIR / "topic_labels.json").read_text())

    titles_by_id = {}
    with open(DATA_DIR / "cards_v2.jsonl") as f:
        for line in f:
            c = json.loads(line)
            titles_by_id[c["id"]] = c.get("title") or ""

    # Collect titles per (level, topic)
    jobs = []
    for level in levels["level_order"]:
        assignments = levels["levels"][level]
        by_topic = defaultdict(list)
        for doc_idx, topic in enumerate(assignments):
            if topic == -1:
                continue
            title = titles_by_id.get(levels["ids"][doc_idx])
            if title:
                by_topic[topic].append(title)
        for topic, titles in by_topic.items():
            keywords = labels.get(level, {}).get(str(topic), "")
            jobs.append((level, topic, titles, keywords))

    print(f"Labeling {len(jobs)} (level, topic) pairs with {model}...", file=sys.stderr)

    def run(job):
        level, topic, titles, keywords = job
        try:
            label = ask(endpoint, key, model, label_prompt(titles, keywords))
            return level, topic, label
        except Exception as e:  # keep keyword fallback on any failure
            print(f"  ! {level}/{topic}: {e}", file=sys.stderr)
            return level, topic, None

    done = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for level, topic, label in pool.map(run, jobs):
            if label:
                labels.setdefault(level, {})[str(topic)] = label
            done += 1
            if done % 25 == 0:
                print(f"  {done}/{len(jobs)}", file=sys.stderr)

    out = DATA_DIR / "topic_labels.json"
    out.write_text(json.dumps(labels, indent=2))
    print(f"✓ Wrote {out}")


if __name__ == "__main__":
    main()
