# Pipeline Specification

## Overview

The pipeline transforms raw conversations into visualizable 3D points with topic labels. It runs locally and is designed to be reproducible and resumable.

```
┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐
│  Import │ -> │  Embed  │ -> │ Reduce  │ -> │ Cluster │ -> │  Label  │
└─────────┘    └─────────┘    └─────────┘    └─────────┘    └─────────┘
     │              │              │              │              │
     v              v              v              v              v
  SQLite:       SQLite:        SQLite:        SQLite:        SQLite:
conversations  embeddings    projections    cluster_       topics
  messages                                  assignments
```

## Stage 1: Import

**Purpose**: Parse provider exports into canonical data model.

**Input**: 
- Path to export directory (e.g., `~/Downloads/chatgpt_export/`)
- Provider hint (optional; auto-detect if not provided)

**Process**:
1. Detect provider using adapter detection
2. Parse export using appropriate adapter
3. Insert/update conversations and messages in SQLite
4. Record import run in `import_runs`

**Output**:
- Rows in `conversations` table
- Rows in `messages` table
- Row in `import_runs` table

**Config**:
```yaml
import:
  skip_empty_conversations: true
  max_message_length: 50000  # Truncate very long messages
```

**CLI**:
```bash
semantic-atlas import --path ~/Downloads/chatgpt_export/
semantic-atlas import --path ~/Downloads/claude_export/ --provider claude
```

---

## Stage 2: Embed

**Purpose**: Generate vector embeddings for each conversation.

**Input**:
- Conversations from SQLite (those without embeddings, or all if force)

**Process**:
1. For each conversation:
   a. Construct document text from messages
   b. Generate embedding using local model
   c. Store vector in `embeddings` table
2. Record pipeline run

**Document Construction**:
```python
def build_document(conversation, messages) -> str:
    """Build text to embed from conversation."""
    parts = []
    if conversation.title:
        parts.append(f"Title: {conversation.title}")
    
    for msg in messages[:20]:  # Limit to first 20 messages
        role = msg.role.upper()
        content = msg.content[:2000]  # Truncate long messages
        parts.append(f"{role}: {content}")
    
    return "\n\n".join(parts)
```

**Embedding Model**:
- Default: `sentence-transformers/all-MiniLM-L6-v2` (384 dims, fast, local)
- Alternative: `all-mpnet-base-v2` (768 dims, better quality)
- Store model name/version in `embeddings.model_name`

**Output**:
- Rows in `embeddings` table (one per conversation)
- Row in `pipeline_runs` table

**Config**:
```yaml
embed:
  model: "sentence-transformers/all-MiniLM-L6-v2"
  batch_size: 32
  max_document_length: 8000  # Truncate before embedding
  device: "auto"  # cpu, cuda, mps
```

**CLI**:
```bash
semantic-atlas embed
semantic-atlas embed --model all-mpnet-base-v2 --force
```

---

## Stage 3: Reduce (UMAP)

**Purpose**: Project high-dimensional embeddings to 3D for visualization.

**Input**:
- All embeddings from SQLite

**Process**:
1. Load all embedding vectors into numpy array
2. Run UMAP dimensionality reduction to 3D
3. Store x, y, z coordinates in `projections` table
4. Record pipeline run with UMAP params

**UMAP Configuration**:
```python
import umap

reducer = umap.UMAP(
    n_components=3,
    n_neighbors=15,      # Balance local/global structure
    min_dist=0.1,        # How tightly points cluster
    metric='cosine',     # Match embedding similarity
    random_state=42,     # Reproducibility
)
```

**Output**:
- Rows in `projections` table (one per conversation)
- Row in `pipeline_runs` table

**Config**:
```yaml
reduce:
  n_components: 3
  n_neighbors: 15
  min_dist: 0.1
  metric: "cosine"
  random_state: 42
```

**CLI**:
```bash
semantic-atlas reduce
semantic-atlas reduce --n-neighbors 30 --min-dist 0.05
```

---

## Stage 4: Cluster (HDBSCAN)

**Purpose**: Group conversations by semantic similarity at multiple granularity levels.

**Input**:
- Embeddings from SQLite (or projections — embeddings preferred for clustering)

**Process**:
1. Load embeddings (not projections — cluster in high-dim space)
2. Run HDBSCAN for base clustering
3. Generate hierarchy at multiple levels (e.g., 10, 25, 50, 100 topics)
4. Store assignments in `cluster_assignments` table
5. Record pipeline run

**HDBSCAN Configuration**:
```python
import hdbscan

clusterer = hdbscan.HDBSCAN(
    min_cluster_size=10,      # Minimum conversations per cluster
    min_samples=5,            # Core point density
    metric='euclidean',       # On UMAP-reduced space
    cluster_selection_method='eom',  # Excess of mass
    prediction_data=True,     # For hierarchy extraction
)
```

**Hierarchy Levels**:
Use BERTopic-style hierarchical reduction or manual merging:
- Level "leaf": Original HDBSCAN clusters
- Level "50": Merge to ~50 topics
- Level "25": Merge to ~25 topics  
- Level "10": Merge to ~10 topics

**Output**:
- Rows in `cluster_assignments` table (one per conversation per level)
- Row in `pipeline_runs` table

**Config**:
```yaml
cluster:
  min_cluster_size: 10
  min_samples: 5
  levels: ["10", "25", "50", "leaf"]
```

**CLI**:
```bash
semantic-atlas cluster
semantic-atlas cluster --min-cluster-size 20
```

---

## Stage 5: Label

**Purpose**: Generate human-readable labels for each topic cluster.

**Input**:
- Cluster assignments from SQLite
- Conversations/messages for representative sampling

**Process**:
1. For each topic at each level:
   a. Sample N representative conversations (e.g., 5-10)
   b. Extract key terms or generate label
   c. Store label in `topics` table
2. Record pipeline run

**Labeling Strategies**:

**Option A: TF-IDF Keywords** (fast, no API)
```python
def label_topic_tfidf(conversation_texts: list[str], n_words: int = 4) -> str:
    """Extract top TF-IDF terms as label."""
    from sklearn.feature_extraction.text import TfidfVectorizer
    
    vectorizer = TfidfVectorizer(max_features=100, stop_words='english')
    tfidf = vectorizer.fit_transform(conversation_texts)
    
    # Get top terms
    mean_tfidf = tfidf.mean(axis=0).A1
    top_indices = mean_tfidf.argsort()[-n_words:][::-1]
    terms = [vectorizer.get_feature_names_out()[i] for i in top_indices]
    
    return " / ".join(terms)
```

**Option B: LLM Summarization** (better quality, needs API or local model)
```python
def label_topic_llm(conversation_samples: list[str]) -> str:
    """Use LLM to generate topic label."""
    prompt = f"""Given these conversation excerpts from the same topic cluster, 
    generate a short (2-5 word) descriptive label:
    
    {conversation_samples}
    
    Label:"""
    
    # Call local LLM or API
    return llm.complete(prompt).strip()
```

**Output**:
- Rows in `topics` table
- Row in `pipeline_runs` table

**Config**:
```yaml
label:
  strategy: "tfidf"  # or "llm"
  samples_per_topic: 5
  # If using LLM:
  llm_model: "ollama/llama3"  # Local preferred
```

**CLI**:
```bash
semantic-atlas label
semantic-atlas label --strategy llm --model ollama/llama3
```

---

## Full Pipeline

**CLI**:
```bash
# Run all stages
semantic-atlas pipeline --path ~/Downloads/chatgpt_export/

# Equivalent to:
semantic-atlas import --path ~/Downloads/chatgpt_export/
semantic-atlas embed
semantic-atlas reduce
semantic-atlas cluster
semantic-atlas label
```

**Incremental Runs**:
- Each stage checks if work is needed
- `--force` flag to recompute even if exists
- Embed only processes conversations without embeddings
- Reduce/cluster/label rerun if embedding changed

---

## Reproducibility

Every pipeline run records:
- Timestamp
- Config parameters used
- Model versions
- Random seeds

Query audit trail:
```sql
SELECT * FROM pipeline_runs ORDER BY started_at DESC;
```

---

## Error Handling

| Error | Handling |
|-------|----------|
| Import parse failure | Skip conversation, log, continue |
| Embedding OOM | Reduce batch size, retry |
| UMAP failure | Log and abort stage |
| Empty cluster (0 docs) | Assign to noise (-1) |
| Label generation fail | Use fallback "Topic N" |

---

## Performance Targets

| Stage | Target (5k conversations) |
|-------|---------------------------|
| Import | < 30 seconds |
| Embed | < 5 minutes (CPU) / < 1 min (GPU) |
| Reduce | < 30 seconds |
| Cluster | < 30 seconds |
| Label | < 2 minutes (TF-IDF) / varies (LLM) |

---

## Legacy Reference

| Stage | Legacy Script | Key Functions |
|-------|---------------|---------------|
| Embed | `legacy/scripts/embed_and_cluster_v2.py` | Lines 30-100 |
| Reduce | `legacy/scripts/embed_and_cluster_v2.py` | Lines 100-150 |
| Cluster | `legacy/scripts/embed_and_cluster_v2.py` | Lines 150-200 |
| Label | `legacy/scripts/generate_cluster_labels.py` | Full file |
| Hierarchy | `legacy/scripts/bertopic_hierarchy.py` | Topic level generation |
