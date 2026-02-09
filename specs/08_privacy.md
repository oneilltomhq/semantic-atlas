# Privacy & Security Specification

## Core Principle

**All data stays on the user's machine.** Semantic Atlas is designed as a local-first application with zero remote data transmission by default.

---

## Threat Model

### In Scope

| Threat | Mitigation |
|--------|------------|
| Accidental data exposure via git | `.gitignore` excludes all user data directories |
| Data persistence after deletion | Clear command removes DB + all artifacts |
| Logs containing conversation content | Content redacted from logs by default |
| Embedding model network calls | Default model runs fully locally |

### Out of Scope

| Threat | Reason |
|--------|--------|
| Malware on user's machine | Beyond application scope |
| Physical device theft | OS-level encryption responsibility |
| Browser cache exposure | Standard browser security applies |

---

## Data Storage

### Locations

All user data stored under `~/.semantic-atlas/` (configurable via `SEMANTIC_ATLAS_DATA_DIR`):

```
~/.semantic-atlas/
├── config.yaml           # User preferences (no PII)
├── semantic_atlas.db       # SQLite database (contains conversation data)
├── imports/              # Raw export files (user-provided)
│   ├── chatgpt/
│   ├── claude/
│   └── gemini/
├── embeddings/           # Computed vectors (derived, can be regenerated)
└── logs/                 # Application logs (content-redacted)
```

### What Contains Sensitive Data

| Location | Contains PII/Content | Notes |
|----------|---------------------|-------|
| `semantic_atlas.db` | Yes | Full conversation text |
| `imports/` | Yes | Raw exports from providers |
| `embeddings/` | Indirect | Vectors can theoretically be inverted |
| `logs/` | No | Content redacted |
| `config.yaml` | No | Only preferences |

---

## Network Policy

### Default: No Network

The application makes **zero network requests** by default:

- Embedding model: Downloaded once, runs locally
- API server: Binds to `127.0.0.1` only
- Frontend: Served locally, fetches from localhost

### Optional Network (Explicit Opt-in)

Users may opt into network features:

| Feature | Network Use | How to Enable |
|---------|-------------|---------------|
| LLM topic labeling | API call to LLM provider | `--label-strategy llm --model openai/gpt-4` |
| Model download | One-time Hugging Face download | Automatic on first `embed` |

When network is used, inform user:
```
⚠️  Using OpenAI API for topic labeling. Conversation samples will be sent.
    Disable with: --label-strategy tfidf
```

---

## Embedding Model Privacy

### Local Models (Recommended)

Default embedding model runs entirely locally:
- `sentence-transformers/all-MiniLM-L6-v2`
- Downloaded once from Hugging Face
- No conversation content sent externally

### Embedding Inversion Risk

Embeddings are compressed representations of text. While not human-readable, research has shown embeddings can sometimes be partially inverted to recover original text.

**Mitigations**:
- Embeddings stored locally only
- Not included in any exports by default
- Users warned in documentation

---

## Logging Policy

### What Is Logged

```
[INFO] Importing 1,234 conversations from chatgpt
[INFO] Embedded 1,234 documents using all-MiniLM-L6-v2
[INFO] Found 48 clusters at level 50
[ERROR] Failed to parse conversation abc123: Invalid JSON
```

### What Is NOT Logged

- Conversation titles
- Message content
- File paths containing usernames
- Any PII

### Log Redaction

```python
def redact_for_log(text: str) -> str:
    """Remove any potential PII from log messages."""
    # Replace file paths with generic
    text = re.sub(r'/Users/[^/]+/', '/Users/<user>/', text)
    text = re.sub(r'/home/[^/]+/', '/home/<user>/', text)
    # Truncate any long strings (might be content)
    if len(text) > 200:
        text = text[:200] + '...'
    return text
```

---

## Data Deletion

### Full Deletion

```bash
semantic-atlas nuke
```

Or manually:
```bash
rm -rf ~/.semantic-atlas/
```

This removes:
- All conversations and messages
- All embeddings and clusters
- All raw imports
- All logs
- Application configuration

### Selective Deletion

```bash
# Delete specific provider
semantic-atlas delete --provider chatgpt

# Delete by date range
semantic-atlas delete --before 2023-01-01

# Rebuild derived data (keeps imports, regenerates embeddings/clusters)
semantic-atlas rebuild
```

---

## Browser Security

### Frontend Isolation

- Frontend served on `localhost:5173` (dev) or bundled
- Only communicates with `localhost:8000` API
- No external resources loaded
- No analytics or tracking scripts

### Content Security

- Conversation content displayed in text, not rendered as HTML
- XSS prevention via proper escaping
- No `eval()` or dynamic code execution

---

## Configuration File

`~/.semantic-atlas/config.yaml` contains only non-sensitive preferences:

```yaml
# Safe to share/backup
theme: dark
default_topic_level: 50
embedding_model: sentence-transformers/all-MiniLM-L6-v2

# No paths, no credentials, no PII
```

---

## Export/Sharing

### What Can Be Exported

Users may export:
- Cluster labels and statistics (no content)
- UMAP coordinates (no content, low inversion risk)
- Anonymized/aggregated analytics

### What Should NOT Be Exported

- Full conversation database
- Raw imports
- Embeddings (inversion risk)
- Message content in any form

### Export Command (Future)

```bash
# Export only metadata
semantic-atlas export --format json --metadata-only > my_stats.json
```

Output:
```json
{
  "conversation_count": 5155,
  "provider_breakdown": {"chatgpt": 3606, "claude": 1549},
  "date_range": ["2023-03-15", "2024-12-01"],
  "topics": [
    {"id": 0, "label": "Programming / Python", "count": 342},
    ...
  ]
}
```

---

## Documentation Requirements

README must include:

```markdown
## Privacy

Semantic Atlas runs entirely on your machine:

- ✅ All processing happens locally
- ✅ No data is sent to any server
- ✅ No analytics or tracking
- ✅ Easy data deletion: `semantic-atlas nuke`

Your conversations never leave your computer.
```

---

## Audit Checklist

Before each release, verify:

- [ ] No hardcoded external URLs (except model downloads)
- [ ] API binds to 127.0.0.1 only
- [ ] Logs contain no conversation content
- [ ] `.gitignore` includes all data paths
- [ ] Default embedding model is local
- [ ] Deletion commands work correctly
- [ ] README privacy section accurate
