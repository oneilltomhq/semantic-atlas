#!/usr/bin/env python3
"""
Extract sample "conversation cards" from ChatGPT, Claude, and Gemini exports.
Card = title + first N user messages (heuristic, no LLM needed)
"""

import json
import re
from pathlib import Path
from html import unescape


def strip_html(html: str) -> str:
    """Remove HTML tags and unescape entities."""
    text = re.sub(r'<[^>]+>', '', html)
    return unescape(text).strip()


def extract_chatgpt_cards(path: Path, max_convos: int = 10, max_user_msgs: int = 3):
    """Extract cards from ChatGPT conversations.json"""
    with open(path) as f:
        convos = json.load(f)
    
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("title", "Untitled")
        conv_id = convo.get("conversation_id", convo.get("id", "unknown"))
        
        # Walk the mapping to extract user messages in order
        mapping = convo.get("mapping", {})
        messages = []
        for node_id, node in mapping.items():
            msg = node.get("message")
            if not msg:
                continue
            author = msg.get("author", {})
            if author.get("role") != "user":
                continue
            content = msg.get("content", {})
            # Skip system context messages
            if content.get("content_type") == "user_editable_context":
                continue
            parts = content.get("parts", [])
            text = " ".join(str(p) for p in parts if isinstance(p, str)).strip()
            if text:
                ts = msg.get("create_time", 0)
                messages.append((ts or 0, text))
        
        # Sort by timestamp and take first N
        messages.sort(key=lambda x: x[0])
        user_texts = [m[1] for m in messages[:max_user_msgs]]
        
        card_text = f"# {title}\n\n" + "\n\n".join(user_texts)
        cards.append({
            "source": "chatgpt",
            "id": f"chatgpt:{conv_id}",
            "title": title,
            "user_messages": user_texts,
            "card_text": card_text,
            "char_count": len(card_text)
        })
    
    return cards


def extract_claude_cards(path: Path, max_convos: int = 10, max_user_msgs: int = 3):
    """Extract cards from Claude conversations.json"""
    with open(path) as f:
        convos = json.load(f)
    
    cards = []
    for convo in convos[:max_convos]:
        title = convo.get("name", "Untitled")
        conv_id = convo.get("uuid", "unknown")
        
        messages = convo.get("chat_messages", [])
        user_texts = []
        for msg in messages:
            if msg.get("sender") == "human" and len(user_texts) < max_user_msgs:
                text = msg.get("text", "").strip()
                if text:
                    user_texts.append(text)
        
        card_text = f"# {title}\n\n" + "\n\n".join(user_texts)
        cards.append({
            "source": "claude",
            "id": f"claude:{conv_id}",
            "title": title,
            "user_messages": user_texts,
            "card_text": card_text,
            "char_count": len(card_text)
        })
    
    return cards


def extract_gemini_cards(path: Path, max_convos: int = 10, max_user_msgs: int = 3):
    """Extract cards from Gemini MyActivity.json
    
    Gemini structure is activity-based, not conversation-based.
    Each activity has a "Prompted {text}" title pattern.
    We'll group consecutive activities as a pseudo-conversation.
    """
    with open(path) as f:
        activities = json.load(f)
    
    # For now, treat each activity as a mini-conversation
    # (Gemini doesn't have clear conversation boundaries)
    cards = []
    for i, activity in enumerate(activities[:max_convos]):
        title_raw = activity.get("title", "")
        
        # Extract user prompt from "Prompted {text}" pattern
        user_text = ""
        if title_raw.startswith("Prompted "):
            user_text = title_raw[9:].strip()
        else:
            user_text = title_raw
        
        # Use first N chars as title
        title = user_text[:80] + "..." if len(user_text) > 80 else user_text
        
        # Check for media
        has_image = bool(activity.get("imageFile"))
        has_attachments = bool(activity.get("attachedFiles"))
        
        card_text = f"# {title}\n\n{user_text}"
        if has_image:
            card_text += f"\n\n[IMAGE: {activity.get('imageFile')}]"
        
        cards.append({
            "source": "gemini",
            "id": f"gemini:activity-{i}",
            "title": title,
            "user_messages": [user_text] if user_text else [],
            "card_text": card_text,
            "char_count": len(card_text),
            "has_image": has_image,
            "has_attachments": has_attachments
        })
    
    return cards


def main():
    base = Path("/app/old_projects/gdpr")
    out_dir = Path("/app/data")
    out_dir.mkdir(exist_ok=True)
    
    print("=" * 80)
    print("EXTRACTING ALL CONVERSATION CARDS (ChatGPT + Claude)")
    print("=" * 80)
    
    # ChatGPT - all conversations
    print("\nProcessing ChatGPT...")
    chatgpt_cards = extract_chatgpt_cards(base / "chatgpt/conversations.json", max_convos=99999)
    print(f"  → {len(chatgpt_cards)} conversations")
    
    # Claude - all conversations
    print("Processing Claude...")
    claude_cards = extract_claude_cards(base / "claude/conversations.json", max_convos=99999)
    print(f"  → {len(claude_cards)} conversations")
    
    all_cards = chatgpt_cards + claude_cards
    
    # Stats
    print("\n" + "=" * 40)
    print("CARD LENGTH STATS")
    print("=" * 40)
    lengths = [c['char_count'] for c in all_cards]
    
    # Percentiles
    sorted_lengths = sorted(lengths)
    p50 = sorted_lengths[len(sorted_lengths) // 2]
    p90 = sorted_lengths[int(len(sorted_lengths) * 0.9)]
    p99 = sorted_lengths[int(len(sorted_lengths) * 0.99)]
    
    print(f"Total conversations: {len(all_cards)}")
    print(f"Min: {min(lengths)} chars")
    print(f"P50: {p50} chars")
    print(f"P90: {p90} chars")
    print(f"P99: {p99} chars")
    print(f"Max: {max(lengths)} chars")
    print(f"Avg: {sum(lengths) // len(lengths)} chars")
    
    # Empty cards
    empty = [c for c in all_cards if len(c['user_messages']) == 0]
    print(f"\nEmpty cards (no user messages): {len(empty)}")
    
    # Sample of titles
    print("\n" + "=" * 40)
    print("SAMPLE TITLES (random 10)")
    print("=" * 40)
    import random
    for card in random.sample(all_cards, min(10, len(all_cards))):
        print(f"  [{card['source']}] {card['title'][:60]}")
    
    # Write JSONL
    out_file = out_dir / "cards.jsonl"
    with open(out_file, "w") as f:
        for card in all_cards:
            f.write(json.dumps(card) + "\n")
    print(f"\n✓ Wrote {len(all_cards)} cards to {out_file}")


if __name__ == "__main__":
    main()
