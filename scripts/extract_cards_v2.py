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
from pathlib import Path
from html import unescape

MAX_TURN_CHARS = 1500
MAX_TOTAL_CHARS = 6000
CHUNK_SIZE_CHARS = 3000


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
        
        text = text.strip()
        if not text:
            continue
        
        turns.append({
            "role": role,
            "text": text,
            "timestamp": 0
        })
    
    return turns


def extract_chatgpt_cards(path: Path, max_convos: int = 99999):
    """Extract cards from ChatGPT conversations.json"""
    with open(path) as f:
        convos = json.load(f)
    
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("title", "Untitled")
        conv_id = convo.get("conversation_id", convo.get("id", "unknown"))
        
        all_turns = extract_chatgpt_turns(convo)
        if not all_turns:
            continue
        
        key_turns = select_key_turns(all_turns)
        card_text = build_card_text(title, key_turns)
        chunks = create_chunks(title, all_turns)
        
        cards.append({
            "source": "chatgpt",
            "id": f"chatgpt:{conv_id}",
            "title": title,
            "card_text": card_text[:MAX_TOTAL_CHARS],
            "char_count": len(card_text),
            "turn_count": len(all_turns),
            "chunks": chunks,
            "chunk_count": len(chunks),
        })
    
    return cards


def extract_claude_cards(path: Path, max_convos: int = 99999):
    """Extract cards from Claude conversations.json"""
    with open(path) as f:
        convos = json.load(f)
    
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("name", "Untitled")
        conv_id = convo.get("uuid", "unknown")
        
        all_turns = extract_claude_turns(convo)
        if not all_turns:
            continue
        
        key_turns = select_key_turns(all_turns)
        card_text = build_card_text(title, key_turns)
        chunks = create_chunks(title, all_turns)
        
        cards.append({
            "source": "claude",
            "id": f"claude:{conv_id}",
            "title": title,
            "card_text": card_text[:MAX_TOTAL_CHARS],
            "char_count": len(card_text),
            "turn_count": len(all_turns),
            "chunks": chunks,
            "chunk_count": len(chunks),
        })
    
    return cards


def main():
    base = Path("/app/old_projects/gdpr")
    out_dir = Path("/app/data")
    out_dir.mkdir(exist_ok=True)
    
    print("=" * 80)
    print("EXTRACTING CONVERSATION CARDS V2 (with assistant turns + chunking)")
    print("=" * 80)
    
    print("\nProcessing ChatGPT...")
    chatgpt_cards = extract_chatgpt_cards(base / "chatgpt/conversations.json")
    print(f"  → {len(chatgpt_cards)} conversations")
    
    print("Processing Claude...")
    claude_cards = extract_claude_cards(base / "claude/conversations.json")
    print(f"  → {len(claude_cards)} conversations")
    
    all_cards = chatgpt_cards + claude_cards
    
    # Stats
    print("\n" + "=" * 40)
    print("CARD STATS")
    print("=" * 40)
    
    lengths = [c['char_count'] for c in all_cards]
    turn_counts = [c['turn_count'] for c in all_cards]
    chunk_counts = [c['chunk_count'] for c in all_cards]
    total_chunks = sum(chunk_counts)
    
    sorted_lengths = sorted(lengths)
    p50 = sorted_lengths[len(sorted_lengths) // 2]
    p90 = sorted_lengths[int(len(sorted_lengths) * 0.9)]
    
    print(f"Total conversations: {len(all_cards)}")
    print(f"Total chunks: {total_chunks}")
    print(f"Avg chunks/conversation: {total_chunks / len(all_cards):.1f}")
    print(f"Card length - P50: {p50}, P90: {p90}, Max: {max(lengths)}")
    print(f"Turn count - Min: {min(turn_counts)}, Avg: {sum(turn_counts)//len(turn_counts)}, Max: {max(turn_counts)}")
    
    # Sample card
    print("\n" + "=" * 40)
    print("SAMPLE CARD (first ChatGPT)")
    print("=" * 40)
    sample = chatgpt_cards[0] if chatgpt_cards else claude_cards[0]
    print(sample['card_text'][:1000])
    
    # Write cards
    out_file = out_dir / "cards_v2.jsonl"
    with open(out_file, "w") as f:
        for card in all_cards:
            f.write(json.dumps(card) + "\n")
    print(f"\n✓ Wrote {len(all_cards)} cards to {out_file}")
    
    # Write chunks separately for embedding
    chunks_file = out_dir / "chunks_v2.jsonl"
    with open(chunks_file, "w") as f:
        for card in all_cards:
            for i, chunk in enumerate(card['chunks']):
                f.write(json.dumps({
                    "id": card['id'],
                    "chunk_idx": i,
                    "chunk_text": chunk,
                    "source": card['source'],
                    "title": card['title'],
                }) + "\n")
    print(f"✓ Wrote {total_chunks} chunks to {chunks_file}")


if __name__ == "__main__":
    main()
