#!/usr/bin/env python3
"""
Improved conversation card extraction with:
- Both user AND assistant messages
- Smart turn selection (first 2 + last 2 user, last assistant)
- Speaker labels
- Turn-aware chunking for long conversations
"""

import json
import re
import os
import sys
import zipfile
import hashlib
from datetime import datetime
from pathlib import Path
from html import unescape

MAX_TURN_CHARS = 1500
MAX_TOTAL_CHARS = 6000
CHUNK_SIZE_CHARS = 3000

# Repo-relative paths (override with env vars). No more hardcoded /app/... .
REPO_ROOT = Path(__file__).resolve().parent.parent
IMPORTS_DIR = Path(os.environ.get("SEMANTIC_ATLAS_IMPORTS", REPO_ROOT / "imports"))
DATA_DIR = Path(os.environ.get("SEMANTIC_ATLAS_DATA", REPO_ROOT / "data"))


def warn(msg: str) -> None:
    print(f"  ⚠️  {msg}", file=sys.stderr)


def to_epoch(value) -> float:
    """Normalize a timestamp (epoch number or ISO-8601 string) to epoch seconds."""
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return 0.0
    return 0.0


def content_hash(text: str) -> str:
    """Stable short hash of card text, used to skip re-embedding unchanged cards."""
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


def strip_html(html: str) -> str:
    text = re.sub(r'<[^>]+>', '', html)
    return unescape(text).strip()


def truncate_turn(text: str, max_chars: int = MAX_TURN_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + "..."


def compress_code_blocks(text: str) -> str:
    """Replace long code blocks with a placeholder to save space."""
    def replace_code(match):
        code = match.group(1)
        lines = code.strip().split('\n')
        if len(lines) > 10:
            preview = '\n'.join(lines[:3])
            return f"```\n{preview}\n... ({len(lines)} lines of code)\n```"
        return match.group(0)
    
    return re.sub(r'```[\w]*\n(.*?)```', replace_code, text, flags=re.DOTALL)


def select_key_turns(turns: list[dict], max_turns: int = 8) -> list[dict]:
    """
    Select the most informative turns:
    - First 2 user turns (initial intent)
    - Last 2 user turns (where it ended up)
    - Last assistant turn (final answer)
    - Plus any turns with code/errors
    """
    if len(turns) <= max_turns:
        return turns
    
    selected_indices = set()
    
    user_indices = [i for i, t in enumerate(turns) if t['role'] == 'user']
    assistant_indices = [i for i, t in enumerate(turns) if t['role'] == 'assistant']
    
    # First 2 user turns
    for idx in user_indices[:2]:
        selected_indices.add(idx)
    
    # Last 2 user turns
    for idx in user_indices[-2:]:
        selected_indices.add(idx)
    
    # Last assistant turn
    if assistant_indices:
        selected_indices.add(assistant_indices[-1])
    
    # First assistant turn (often contains key context)
    if assistant_indices:
        selected_indices.add(assistant_indices[0])
    
    # Add turns with code blocks or error keywords
    error_keywords = ['error', 'exception', 'failed', 'traceback', 'bug', 'fix']
    for i, turn in enumerate(turns):
        if len(selected_indices) >= max_turns:
            break
        text_lower = turn['text'].lower()
        has_code = '```' in turn['text']
        has_error = any(kw in text_lower for kw in error_keywords)
        if has_code or has_error:
            selected_indices.add(i)
    
    # Fill remaining slots with evenly distributed turns
    remaining = max_turns - len(selected_indices)
    if remaining > 0:
        all_indices = set(range(len(turns)))
        available = sorted(all_indices - selected_indices)
        if available:
            step = max(1, len(available) // (remaining + 1))
            for i in range(0, len(available), step):
                if len(selected_indices) >= max_turns:
                    break
                selected_indices.add(available[i])
    
    return [turns[i] for i in sorted(selected_indices)]


def build_card_text(title: str, turns: list[dict]) -> str:
    """Build the card text with speaker labels."""
    lines = [f"# {title}", ""]
    
    for turn in turns:
        role = "User" if turn['role'] == 'user' else "Assistant"
        text = compress_code_blocks(turn['text'])
        text = truncate_turn(text)
        lines.append(f"{role}: {text}")
        lines.append("")
    
    return "\n".join(lines)


def create_chunks(title: str, turns: list[dict]) -> list[str]:
    """
    Create chunks from turns, respecting chunk size limits.
    Each chunk is a coherent segment of the conversation.
    """
    if not turns:
        return [f"# {title}"]
    
    chunks = []
    current_chunk_lines = [f"# {title}", ""]
    current_size = len(current_chunk_lines[0])
    
    for turn in turns:
        role = "User" if turn['role'] == 'user' else "Assistant"
        text = compress_code_blocks(turn['text'])
        text = truncate_turn(text)
        turn_text = f"{role}: {text}\n"
        turn_size = len(turn_text)
        
        if current_size + turn_size > CHUNK_SIZE_CHARS and len(current_chunk_lines) > 2:
            chunks.append("\n".join(current_chunk_lines))
            current_chunk_lines = [f"# {title} (continued)", ""]
            current_size = len(current_chunk_lines[0])
        
        current_chunk_lines.append(turn_text)
        current_size += turn_size
    
    if current_chunk_lines:
        chunks.append("\n".join(current_chunk_lines))
    
    return chunks


def extract_chatgpt_turns(convo: dict) -> list[dict]:
    """Extract all turns from a ChatGPT conversation."""
    mapping = convo.get("mapping", {})
    messages = []
    
    for node_id, node in mapping.items():
        msg = node.get("message")
        if not msg:
            continue
        
        author = msg.get("author", {})
        role = author.get("role")
        if role not in ("user", "assistant"):
            continue
        
        content = msg.get("content", {})
        if content.get("content_type") == "user_editable_context":
            continue
        
        parts = content.get("parts", [])
        text = " ".join(str(p) for p in parts if isinstance(p, str)).strip()
        if not text:
            continue
        
        ts = msg.get("create_time", 0)
        messages.append({
            "role": role,
            "text": text,
            "timestamp": ts or 0
        })
    
    messages.sort(key=lambda x: x["timestamp"])
    return messages


def extract_claude_turns(convo: dict) -> list[dict]:
    """Extract all turns from a Claude conversation."""
    messages = convo.get("chat_messages", [])
    turns = []
    
    for msg in messages:
        sender = msg.get("sender")
        if sender == "human":
            role = "user"
        elif sender == "assistant":
            role = "assistant"
        else:
            continue
        
        # Try 'text' first, then 'content' 
        text = msg.get("text", "")
        if not text:
            content = msg.get("content", [])
            if isinstance(content, list):
                text = " ".join(
                    c.get("text", "") for c in content 
                    if isinstance(c, dict) and c.get("type") == "text"
                )
            elif isinstance(content, str):
                text = content

        # Fold in text that Claude pre-extracted from uploaded files (e.g. pasted
        # docs / code). Images carry only a filename and no content, so they're skipped.
        extracted = []
        for att in msg.get("attachments") or []:
            if isinstance(att, dict) and att.get("extracted_content"):
                name = att.get("file_name", "attachment")
                extracted.append(f"[attachment: {name}]\n{att['extracted_content']}")
        if extracted:
            text = (text + "\n\n" + "\n\n".join(extracted)).strip() if text else "\n\n".join(extracted)

        text = text.strip()
        if not text:
            continue

        turns.append({
            "role": role,
            "text": text,
            "timestamp": 0
        })

    return turns


def build_card(source: str, conv_id: str, title: str, all_turns: list[dict], updated_at: float):
    """Assemble a single conversation card from already-extracted turns."""
    key_turns = select_key_turns(all_turns)
    card_text = build_card_text(title, key_turns)
    chunks = create_chunks(title, all_turns)
    return {
        "source": source,
        "id": f"{source}:{conv_id}",
        "title": title,
        "card_text": card_text[:MAX_TOTAL_CHARS],
        "char_count": len(card_text),
        "turn_count": len(all_turns),
        "chunks": chunks,
        "chunk_count": len(chunks),
        "updated_at": updated_at,
        "content_hash": content_hash(card_text[:MAX_TOTAL_CHARS]),
    }


def extract_chatgpt_cards(convos: list, max_convos: int = 99999):
    """Build cards from a parsed ChatGPT conversations list."""
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("title", "Untitled")
        conv_id = convo.get("conversation_id", convo.get("id", "unknown"))
        all_turns = extract_chatgpt_turns(convo)
        if not all_turns:
            continue
        updated_at = to_epoch(convo.get("update_time") or convo.get("create_time"))
        cards.append(build_card("chatgpt", conv_id, title, all_turns, updated_at))
    return cards


def extract_claude_cards(convos: list, max_convos: int = 99999):
    """Build cards from a parsed Claude conversations list."""
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("name", "Untitled")
        conv_id = convo.get("uuid", "unknown")
        all_turns = extract_claude_turns(convo)
        if not all_turns:
            continue
        updated_at = to_epoch(convo.get("updated_at") or convo.get("created_at"))
        cards.append(build_card("claude", conv_id, title, all_turns, updated_at))
    return cards


EXTRACTORS = {"chatgpt": extract_chatgpt_cards, "claude": extract_claude_cards}


def detect_provider(convos) -> str | None:
    """Identify a provider from the shape of its conversations list (not its filename)."""
    if not isinstance(convos, list) or not convos:
        return None
    sample = convos[0]
    if not isinstance(sample, dict):
        return None
    if "mapping" in sample:
        return "chatgpt"
    if "chat_messages" in sample:
        return "claude"
    return None


CONVERSATIONS_FILE_RE = re.compile(r"^conversations(-\d+)?\.json$")


def find_conversations_entries(zf: zipfile.ZipFile) -> list[str]:
    """Locate conversations.json — or sharded conversations-000.json etc. — anywhere
    in the archive (shallowest level wins, ignore mac cruft and shared_conversations)."""
    cands = [
        n for n in zf.namelist()
        if CONVERSATIONS_FILE_RE.match(n.rsplit("/", 1)[-1]) and not n.startswith("__MACOSX")
    ]
    if not cands:
        return []
    depth = min(n.count("/") for n in cands)
    return sorted(n for n in cands if n.count("/") == depth)


def iter_sources(imports_dir: Path):
    """Yield (provider, convos, label) for every usable export in imports/.

    Accepts zip archives (any filename, any batch), a loose conversations.json, or a
    directory containing one. Junk and corrupt inputs are skipped with a warning.
    """
    if not imports_dir.exists():
        warn(f"imports dir does not exist: {imports_dir}")
        return

    for path in sorted(imports_dir.iterdir()):
        if path.name == "README.md" or path.name.startswith("."):
            continue

        convos = None
        if path.suffix.lower() == ".zip":
            try:
                with zipfile.ZipFile(path) as zf:
                    entries = find_conversations_entries(zf)
                    if not entries:
                        warn(f"no conversations*.json inside {path.name} — skipping")
                        continue
                    convos = []
                    for entry in entries:
                        with zf.open(entry) as f:
                            shard = json.load(f)
                        if isinstance(shard, list):
                            convos.extend(shard)
                        else:
                            warn(f"{path.name}:{entry} is not a list — skipping shard")
            except zipfile.BadZipFile:
                warn(f"{path.name} is not a valid zip (corrupt/partial download?) — skipping")
                continue
            except (json.JSONDecodeError, KeyError, OSError) as e:
                warn(f"could not read {path.name} ({e}) — skipping")
                continue
        elif path.name == "conversations.json":
            convos = json.load(open(path))
        elif path.is_dir():
            inner = path / "conversations.json"
            if inner.exists():
                convos = json.load(open(inner))
            else:
                continue
        else:
            continue  # not something we recognize; leave it alone

        provider = detect_provider(convos)
        if not provider:
            warn(f"could not detect provider for {path.name} (no mapping/chat_messages) — skipping")
            continue
        yield provider, convos, path.name


def load_store(cards_path: Path) -> dict:
    """Load the existing additive card store, keyed by id."""
    store = {}
    if cards_path.exists():
        with open(cards_path) as f:
            for line in f:
                line = line.strip()
                if line:
                    card = json.loads(line)
                    # Old store versions wrote null timestamps; normalize so
                    # merge comparisons never see None.
                    if card.get("updated_at") is None:
                        card["updated_at"] = 0.0
                    store[card["id"]] = card
    return store


def merge_cards(store: dict, new_cards: list) -> tuple[int, int]:
    """Merge new cards into the store. Newest-by-timestamp wins; identical re-adds are no-ops.

    Returns (added, updated). 'updated' counts only cards whose content actually changed.
    """
    added = updated = 0
    for card in new_cards:
        old = store.get(card["id"])
        if old is None:
            store[card["id"]] = card
            added += 1
        elif (card.get("updated_at") or 0) >= (old.get("updated_at") or 0):
            if card.get("content_hash") != old.get("content_hash"):
                updated += 1
            store[card["id"]] = card
    return added, updated


def write_outputs(store: dict, data_dir: Path) -> int:
    """Write cards_v2.jsonl and the derived chunks_v2.jsonl from the full store."""
    cards = sorted(store.values(), key=lambda c: (c["source"], c["id"]))

    cards_file = data_dir / "cards_v2.jsonl"
    with open(cards_file, "w") as f:
        for card in cards:
            f.write(json.dumps(card) + "\n")

    total_chunks = 0
    chunks_file = data_dir / "chunks_v2.jsonl"
    with open(chunks_file, "w") as f:
        for card in cards:
            for i, chunk in enumerate(card["chunks"]):
                f.write(json.dumps({
                    "id": card["id"],
                    "chunk_idx": i,
                    "chunk_text": chunk,
                    "source": card["source"],
                    "title": card["title"],
                }) + "\n")
                total_chunks += 1

    print(f"\n✓ Wrote {len(cards)} cards to {cards_file}")
    print(f"✓ Wrote {total_chunks} chunks to {chunks_file}")
    return total_chunks


def main():
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    print("=" * 80)
    print("EXTRACTING CONVERSATION CARDS V2")
    print(f"  imports: {IMPORTS_DIR}")
    print(f"  data:    {DATA_DIR}")
    print("=" * 80)

    store = load_store(DATA_DIR / "cards_v2.jsonl")
    print(f"\nExisting cards in store: {len(store)}")

    found_any = False
    for provider, convos, label in iter_sources(IMPORTS_DIR):
        found_any = True
        print(f"\nProcessing {label} → detected {provider} ({len(convos)} conversations)...")
        new_cards = EXTRACTORS[provider](convos)
        added, updated = merge_cards(store, new_cards)
        print(f"  → {len(new_cards)} cards extracted | {added} new, {updated} updated")

    if not found_any:
        warn(f"no usable exports found in {IMPORTS_DIR}. Drop your export .zip(s) there and re-run.")
        if not store:
            return

    if not store:
        warn("no cards produced.")
        return

    # Stats over the full store
    lengths = [c["char_count"] for c in store.values()]
    turn_counts = [c["turn_count"] for c in store.values()]
    sorted_lengths = sorted(lengths)
    p50 = sorted_lengths[len(sorted_lengths) // 2]
    p90 = sorted_lengths[int(len(sorted_lengths) * 0.9)]
    by_source = {}
    for c in store.values():
        by_source[c["source"]] = by_source.get(c["source"], 0) + 1

    print("\n" + "=" * 40)
    print("STORE STATS")
    print("=" * 40)
    print(f"Total conversations: {len(store)}  ({by_source})")
    print(f"Card length - P50: {p50}, P90: {p90}, Max: {max(lengths)}")
    print(f"Turn count - Min: {min(turn_counts)}, Avg: {sum(turn_counts) // len(turn_counts)}, Max: {max(turn_counts)}")

    write_outputs(store, DATA_DIR)


if __name__ == "__main__":
    main()
