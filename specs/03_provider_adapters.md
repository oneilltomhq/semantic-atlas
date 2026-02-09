# Provider Adapters Specification

## Overview

Each provider adapter transforms a vendor-specific GDPR export into the canonical data model defined in `02_data_model.md`. Adapters are isolated modules that handle parsing quirks without leaking complexity.

## Abstract Interface

```python
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from typing import Iterator, Optional
from pathlib import Path

@dataclass
class RawMessage:
    index: int
    role: str  # canonical: user, assistant, system, tool
    content: str
    created_at: Optional[datetime]
    model: Optional[str]

@dataclass  
class RawConversation:
    native_id: str
    title: Optional[str]
    model: Optional[str]
    created_at: Optional[datetime]
    updated_at: Optional[datetime]
    messages: list[RawMessage]
    metadata: dict  # Provider-specific extras

class BaseAdapter(ABC):
    provider: str  # "chatgpt", "claude", "gemini"
    
    @abstractmethod
    def detect(self, path: Path) -> bool:
        """Return True if this adapter can handle the given export path."""
        pass
    
    @abstractmethod
    def parse(self, path: Path) -> Iterator[RawConversation]:
        """Yield normalized conversations from the export."""
        pass
```

---

## ChatGPT Adapter

### Input Format

**Export source**: ChatGPT Settings → Data Controls → Export Data

**File structure**:
```
chatgpt_export/
├── conversations.json      # Main file
├── chat.html              # HTML viewer (ignore)
├── message_feedback.json  # Feedback data (ignore)
├── model_comparisons.json # A/B tests (ignore)
└── user.json              # Account info (ignore)
```

**conversations.json structure**:
```json
[
  {
    "id": "abc123-...",
    "title": "Conversation Title",
    "create_time": 1678901234.567,      // Unix timestamp
    "update_time": 1678902345.678,
    "mapping": {
      "node-id-1": {
        "id": "node-id-1",
        "message": {
          "author": {"role": "user"},
          "content": {"parts": ["Hello"]},
          "create_time": 1678901234.567
        },
        "parent": null,
        "children": ["node-id-2"]
      },
      "node-id-2": {
        "id": "node-id-2", 
        "message": {
          "author": {"role": "assistant"},
          "content": {"parts": ["Hi there!"]},
          "create_time": 1678901240.123,
          "metadata": {"model_slug": "gpt-4"}
        },
        "parent": "node-id-1",
        "children": []
      }
    },
    "current_node": "node-id-2",
    "default_model_slug": "gpt-4",
    "gizmo_id": null,                   // Custom GPT ID if used
    "is_archived": false
  }
]
```

### Extraction Logic

1. **Detection**: Look for `conversations.json` with array of objects containing `mapping`
2. **Title**: Use `title` field directly
3. **Timestamps**: 
   - `created_at` = `create_time` (Unix → datetime)
   - `updated_at` = `update_time` (Unix → datetime)
4. **Model**: Use `default_model_slug`, override with per-message `metadata.model_slug` if present
5. **Messages**:
   - Traverse `mapping` tree from root following `children`
   - Skip nodes without `message` or with `message.author.role` not in known roles
   - Extract `content.parts` and join (usually single part)
   - Handle `content.content_type` = "text" (skip images, etc. for now)
6. **Role mapping**:
   - "user" → user
   - "assistant" → assistant
   - "system" → system
   - "tool" → tool

### Edge Cases

| Case | Handling |
|------|----------|
| Empty conversation (no messages) | Skip, log warning |
| Branched conversation (multiple children) | Follow `current_node` path only |
| Missing title | Derive from first user message |
| Image/file content | Skip part, keep text parts |
| Tool calls | Include as role=tool |
| Very long content | Truncate at 50k chars, log |

### Legacy Reference

See `legacy/scripts/extract_cards_v2.py` lines 50-120 for working extraction.

Sample fixture: `legacy/old_projects/gdpr/chatgpt/conversations.json`

---

## Claude Adapter

### Input Format

**Export source**: Claude Settings → Export Data

**File structure**:
```
claude_export/
├── conversations.json     # Main file
└── ... (other files)
```

**conversations.json structure**:
```json
[
  {
    "uuid": "abc123-...",
    "name": "Conversation Title",
    "summary": "Auto-generated summary",
    "created_at": "2024-04-15T07:20:54.426228Z",
    "updated_at": "2024-04-15T08:30:00.000000Z",
    "account": {...},
    "chat_messages": [
      {
        "uuid": "msg-123",
        "text": "Hello",
        "sender": "human",
        "created_at": "2024-04-15T07:20:54.426228Z"
      },
      {
        "uuid": "msg-456",
        "text": "Hi there!",
        "sender": "assistant", 
        "created_at": "2024-04-15T07:21:00.000000Z"
      }
    ]
  }
]
```

### Extraction Logic

1. **Detection**: Look for `conversations.json` with array containing `chat_messages`
2. **Title**: Use `name` field
3. **Timestamps**:
   - `created_at` = parse ISO 8601 string
   - `updated_at` = parse ISO 8601 string
4. **Model**: Not reliably available in export (set to null)
5. **Messages**:
   - Iterate `chat_messages` in order
   - Extract `text` as content
   - Extract `created_at` per message
6. **Role mapping**:
   - "human" → user
   - "assistant" → assistant

### Edge Cases

| Case | Handling |
|------|----------|
| Empty chat_messages | Skip, log warning |
| Missing name | Use `summary` or derive from first message |
| Missing timestamps | Use conversation-level timestamps |
| Unicode/emoji | Preserve as-is |

### Bonus Data

Claude exports include `summary` field — store in metadata for potential use.

### Legacy Reference

See `legacy/scripts/extract_cards_v2.py` lines 120-180.

Sample fixture: `legacy/old_projects/gdpr/claude/conversations.json`

---

## Gemini Adapter

### Input Format

**Export source**: Google Takeout → Select "Gemini Apps"

**File structure**:
```
gemini_export/
├── MyActivity.json        # Main conversation data
├── *.jpg, *.png          # Attached images
├── *.wav                 # Voice messages
└── *.pdf                 # Attached documents
```

**MyActivity.json structure**:
```json
[
  {
    "header": "Gemini Apps",
    "title": "Prompted Yes please",
    "time": "2024-02-01T11:46:26.930Z",
    "products": ["Gemini Apps"],
    "activityControls": ["Gemini Apps Activity"],
    "safeHtmlItem": [
      {
        "html": "<p>Here is how to check...</p>"
      }
    ]
  }
]
```

### Extraction Logic

1. **Detection**: Look for `MyActivity.json` with array containing `header: "Gemini Apps"`
2. **Conversation grouping**: Gemini exports activities, not conversations. Group by:
   - Time proximity (messages within 30 min = same conversation)
   - OR treat each activity as separate "micro-conversation"
3. **Title**: Use `title` field (usually starts with "Prompted...")
4. **Timestamps**:
   - `created_at` = parse `time` ISO 8601
   - `updated_at` = same (single activity per entry)
5. **Content**:
   - Parse `safeHtmlItem[].html` and strip HTML tags
   - This contains the response, not the prompt
6. **Messages**:
   - Title often contains prompt hint ("Prompted X")
   - Extract prompt from title if possible
   - Response from safeHtmlItem

### Edge Cases

| Case | Handling |
|------|----------|
| Only response, no prompt | Use title as pseudo-prompt |
| Attached media | Log path in metadata, skip content |
| HTML entities | Decode properly |
| Very short entries | Include (even single-turn is valid) |

### Known Limitations

Gemini export format is less structured than ChatGPT/Claude:
- No clear conversation threading
- Prompt often not explicitly stored
- Model version not available

### Legacy Reference

Sample fixture: `legacy/old_projects/gdpr/gemini/MyActivity.json`

---

## Adapter Registration

```python
# backend/adapters/__init__.py

from .chatgpt import ChatGPTAdapter
from .claude import ClaudeAdapter
from .gemini import GeminiAdapter

ADAPTERS = [
    ChatGPTAdapter(),
    ClaudeAdapter(), 
    GeminiAdapter(),
]

def detect_provider(path: Path) -> BaseAdapter | None:
    """Auto-detect which adapter to use for a given export path."""
    for adapter in ADAPTERS:
        if adapter.detect(path):
            return adapter
    return None
```

---

## Validation Rules

All adapters must validate:

| Check | Action |
|-------|--------|
| native_id is non-empty | Required, fail import if missing |
| At least one message | Skip conversation, log warning |
| Message content is string | Coerce or skip |
| Timestamps parseable | Use None if unparseable |
| No duplicate native_ids | Dedupe on re-import |

---

## Idempotency & Re-import

When re-importing the same export:

1. Generate stable `id` as `{provider}:{native_id}`
2. Check if conversation exists in DB
3. If exists: update metadata, replace messages
4. If new: insert
5. Track import in `import_runs` table

This allows users to re-import updated exports without duplicates.

---

## Testing Strategy

For each adapter:
1. Create minimal fixture in `fixtures/{provider}_sample.json`
2. Test detection returns True
3. Test parse yields expected conversation count
4. Test field extraction matches expected values
5. Test edge cases (empty, malformed, etc.)
