# Data Model & SQLite Schema

## Canonical Entities

### Provider
Enumeration of supported AI platforms:
- `chatgpt`
- `claude`  
- `gemini`

### Conversation
A single conversation thread with an AI assistant.

| Field | Type | Description |
|-------|------|-------------|
| id | string | Stable unique ID: `{provider}:{native_id}` |
| provider | enum | chatgpt, claude, gemini |
| native_id | string | Original ID from export |
| title | string | Conversation title (derived if not present) |
| model | string | Model used (e.g., "gpt-4", "claude-3-opus") — nullable |
| created_at | datetime | When conversation started (UTC) |
| updated_at | datetime | Last message time (UTC) |
| message_count | int | Number of messages |
| user_message_count | int | Number of user messages |
| total_chars | int | Total character count |
| source_path | string | Path to raw export file |
| import_run_id | int | FK to import_runs |

### Message
A single turn in a conversation.

| Field | Type | Description |
|-------|------|-------------|
| id | string | `{conversation_id}:{index}` |
| conversation_id | string | FK to conversations |
| index | int | Position in conversation (0-indexed) |
| role | enum | user, assistant, system, tool |
| content | text | Message content |
| created_at | datetime | Message timestamp (UTC) — nullable |
| model | string | Model for this message — nullable |

### Embedding
Vector representation of a conversation.

| Field | Type | Description |
|-------|------|-------------|
| conversation_id | string | FK to conversations |
| model_name | string | Embedding model used |
| model_version | string | Model version |
| vector | blob | Float32 array |
| pipeline_run_id | int | FK to pipeline_runs |

### Projection
Dimensionality-reduced coordinates for visualization.

| Field | Type | Description |
|-------|------|-------------|
| conversation_id | string | FK to conversations |
| x | float | UMAP x coordinate |
| y | float | UMAP y coordinate |
| z | float | UMAP z coordinate |
| pipeline_run_id | int | FK to pipeline_runs |

### Topic
A cluster of semantically similar conversations.

| Field | Type | Description |
|-------|------|-------------|
| id | int | Topic ID |
| level | string | Hierarchy level (e.g., "10", "25", "50", "leaf") |
| label | string | Human-readable label |
| count | int | Number of conversations |
| pipeline_run_id | int | FK to pipeline_runs |

### ClusterAssignment
Maps conversations to topics at each hierarchy level.

| Field | Type | Description |
|-------|------|-------------|
| conversation_id | string | FK to conversations |
| level | string | Hierarchy level |
| topic_id | int | Topic ID (-1 for noise) |
| pipeline_run_id | int | FK to pipeline_runs |

### ImportRun
Audit log for imports.

| Field | Type | Description |
|-------|------|-------------|
| id | int | Auto-increment |
| provider | enum | Provider imported |
| source_path | string | Path to export |
| started_at | datetime | Start time |
| completed_at | datetime | End time |
| conversation_count | int | Conversations imported |
| status | enum | pending, running, completed, failed |
| error | text | Error message if failed |

### PipelineRun
Audit log for pipeline executions.

| Field | Type | Description |
|-------|------|-------------|
| id | int | Auto-increment |
| stage | enum | embed, reduce, cluster, label |
| started_at | datetime | Start time |
| completed_at | datetime | End time |
| config | json | Parameters used |
| status | enum | pending, running, completed, failed |
| error | text | Error message if failed |

---

## SQLite Schema (DDL)

```sql
-- Schema version tracking
CREATE TABLE schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO schema_version (version) VALUES (1);

-- Import audit
CREATE TABLE import_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL CHECK (provider IN ('chatgpt', 'claude', 'gemini')),
    source_path TEXT NOT NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    conversation_count INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    error TEXT
);

-- Pipeline audit
CREATE TABLE pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stage TEXT NOT NULL CHECK (stage IN ('embed', 'reduce', 'cluster', 'label')),
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    config TEXT, -- JSON
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    error TEXT
);

-- Core data
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,                    -- e.g., "chatgpt:abc123"
    provider TEXT NOT NULL CHECK (provider IN ('chatgpt', 'claude', 'gemini')),
    native_id TEXT NOT NULL,
    title TEXT,
    model TEXT,
    created_at TIMESTAMP,
    updated_at TIMESTAMP,
    message_count INTEGER DEFAULT 0,
    user_message_count INTEGER DEFAULT 0,
    total_chars INTEGER DEFAULT 0,
    source_path TEXT,
    import_run_id INTEGER REFERENCES import_runs(id)
);

CREATE INDEX idx_conversations_provider ON conversations(provider);
CREATE INDEX idx_conversations_created_at ON conversations(created_at);
CREATE INDEX idx_conversations_provider_created ON conversations(provider, created_at);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,                    -- e.g., "chatgpt:abc123:0"
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,                   -- Position in conversation
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
    content TEXT,
    created_at TIMESTAMP,
    model TEXT
);

CREATE INDEX idx_messages_conversation ON messages(conversation_id);

-- Embeddings (vector stored as blob)
CREATE TABLE embeddings (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    model_name TEXT NOT NULL,
    model_version TEXT,
    vector BLOB NOT NULL,                   -- numpy array as bytes
    pipeline_run_id INTEGER REFERENCES pipeline_runs(id)
);

-- 3D projections
CREATE TABLE projections (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    x REAL NOT NULL,
    y REAL NOT NULL,
    z REAL NOT NULL,
    pipeline_run_id INTEGER REFERENCES pipeline_runs(id)
);

-- Topics
CREATE TABLE topics (
    id INTEGER NOT NULL,
    level TEXT NOT NULL,                    -- e.g., "10", "25", "50", "leaf"
    label TEXT,
    count INTEGER DEFAULT 0,
    pipeline_run_id INTEGER REFERENCES pipeline_runs(id),
    PRIMARY KEY (id, level)
);

CREATE INDEX idx_topics_level ON topics(level);

-- Cluster assignments (conversation -> topic per level)
CREATE TABLE cluster_assignments (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    level TEXT NOT NULL,
    topic_id INTEGER NOT NULL,              -- -1 for noise
    pipeline_run_id INTEGER REFERENCES pipeline_runs(id),
    PRIMARY KEY (conversation_id, level)
);

CREATE INDEX idx_cluster_assignments_level_topic ON cluster_assignments(level, topic_id);

-- Full-text search (optional, add when needed)
-- CREATE VIRTUAL TABLE conversations_fts USING fts5(
--     title,
--     content='conversations',
--     content_rowid='rowid'
-- );
```

---

## Normalization Rules

### Message Roles Mapping

| Provider | Native Role | Canonical Role |
|----------|-------------|----------------|
| ChatGPT | "user" | user |
| ChatGPT | "assistant" | assistant |
| ChatGPT | "system" | system |
| ChatGPT | "tool" | tool |
| Claude | "human" | user |
| Claude | "assistant" | assistant |
| Gemini | User turns | user |
| Gemini | Model turns | assistant |

### Timestamp Normalization

- All timestamps stored as UTC
- ChatGPT: Unix timestamps → datetime
- Claude: ISO 8601 strings → datetime
- Gemini: ISO 8601 strings → datetime

### Conversation Title Derivation

Priority order:
1. Native title field (if present and non-empty)
2. First 50 chars of first user message + "..."
3. "Untitled Conversation"

### Model Detection

| Provider | Source |
|----------|--------|
| ChatGPT | `default_model_slug` or per-message `model` in mapping |
| Claude | May be in metadata; often not available |
| Gemini | Often not available in export |

---

## Legacy Field Mapping

Current `conversations_v2.jsonl` → New schema:

| Legacy Field | New Table.Column | Notes |
|--------------|------------------|-------|
| id | conversations.id | Keep format |
| source | conversations.provider | Rename |
| title | conversations.title | Keep |
| card_text | — | Derived; regenerate from messages |
| char_count | conversations.total_chars | Rename |
| turn_count | conversations.message_count | Rename |
| x, y | projections.x, projections.y | Move to projections |
| cluster | cluster_assignments.topic_id | Add level support |
| neighbor_ids | — | Derived; compute on demand |

---

## Migration Strategy

For v1, use "rebuild from scratch" approach:
1. Check `schema_version`
2. If outdated, drop all tables and recreate
3. Re-run imports and pipeline

Future: Add proper migrations when schema stabilizes.

---

## Performance Considerations

- **Indexes**: Pre-created for common filter patterns (provider, date, topic)
- **Pagination**: Use `LIMIT/OFFSET` or cursor-based (conversation_id) for large result sets
- **Embedding storage**: BLOB in SQLite is fine for <100k rows; consider external `.npy` for larger scale
- **Batch inserts**: Use transactions for bulk imports (1000 rows per transaction)
