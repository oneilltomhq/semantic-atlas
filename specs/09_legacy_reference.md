# Legacy Code Reference Guide

## Overview

The original experimental implementation lives in `legacy/` (gitignored in the new repo). This document maps legacy code to new architecture to help with implementation.

---

## Directory Structure

```
legacy/
├── scripts/                    # Python processing scripts
│   ├── extract_cards_v2.py    # Conversation extraction
│   ├── embed_and_cluster_v2.py # Embedding + UMAP + HDBSCAN
│   ├── generate_cluster_labels.py # Topic labeling
│   ├── bertopic_hierarchy.py   # Hierarchical topic levels
│   └── (others)
├── three-app/                  # Frontend application
│   └── src/main.js            # Single-file Three.js app
├── data/                       # Processed outputs
│   ├── conversations_v2.jsonl
│   ├── cards_v2.jsonl
│   ├── umap_3d.jsonl
│   ├── topic_levels.json
│   ├── topic_labels.json
│   └── embeddings_v2.npy
└── old_projects/gdpr/          # Raw GDPR exports
    ├── chatgpt/conversations.json
    ├── claude/conversations.json
    └── gemini/MyActivity.json
```

---

## Script-by-Script Analysis

### `extract_cards_v2.py` (~356 lines)

**Purpose**: Extract conversations from ChatGPT and Claude exports, create "cards" for display.

**What to Reuse**:
- ChatGPT `mapping` traversal logic (lines 50-90)
- Claude message extraction (lines 120-150)
- Title derivation fallback logic

**What to Change**:
- Output to SQLite instead of JSONL
- Add Gemini support
- Extract timestamps (currently dropped)
- Extract model info (currently dropped)

**Key Functions**:
```python
# Legacy
def extract_chatgpt_conversations(data):
    # Traverses mapping tree, extracts messages
    
def extract_claude_conversations(data):
    # Iterates chat_messages array

def create_card(conv, messages):
    # Builds display card with truncated preview
```

**Output Format** (legacy):
```json
{
  "id": "chatgpt:abc123",
  "source": "chatgpt",
  "title": "...",
  "card_text": "...",
  "char_count": 1234,
  "turn_count": 5
}
```

---

### `embed_and_cluster_v2.py` (~289 lines)

**Purpose**: Generate embeddings, run UMAP, cluster with HDBSCAN.

**What to Reuse**:
- Document construction from cards (lines 30-60)
- Embedding batch processing (lines 60-100)
- UMAP parameters that worked well (lines 100-130)
- HDBSCAN configuration (lines 130-170)

**What to Change**:
- Read from SQLite instead of JSONL
- Store outputs in SQLite
- Separate into distinct pipeline stages
- Add progress reporting

**Key Parameters** (verified working):
```python
# Embedding
model = SentenceTransformer('all-MiniLM-L6-v2')
batch_size = 32

# UMAP
umap.UMAP(
    n_components=3,
    n_neighbors=15,
    min_dist=0.1,
    metric='cosine',
    random_state=42
)

# HDBSCAN
hdbscan.HDBSCAN(
    min_cluster_size=10,
    min_samples=5,
    metric='euclidean',
    cluster_selection_method='eom'
)
```

**Output Files** (legacy):
- `embeddings_v2.npy` - numpy array of vectors
- `umap_3d.jsonl` - {id, x, y, z} per line
- `clusters.jsonl` - {id, cluster} per line

---

### `generate_cluster_labels.py` (~261 lines)

**Purpose**: Generate human-readable labels for clusters using LLM.

**What to Reuse**:
- Representative sample selection logic
- Prompt template for LLM labeling
- TF-IDF fallback approach

**What to Change**:
- Make LLM optional (TF-IDF default)
- Support local LLMs (Ollama)
- Store labels in SQLite

**Key Logic**:
```python
def get_representative_docs(cluster_id, n=5):
    # Select diverse samples from cluster
    
def generate_label_llm(docs):
    # Prompt: "Given these conversations, provide a 2-5 word topic label"
    
def generate_label_tfidf(docs):
    # Extract top TF-IDF terms
```

---

### `bertopic_hierarchy.py` (~456 lines)

**Purpose**: Create hierarchical topic levels (10, 25, 50, leaf).

**What to Reuse**:
- Hierarchy reduction logic
- Level assignment algorithm
- Topic merging criteria

**What to Change**:
- Integrate with main pipeline
- Store all levels in single DB table

**Key Concept**:
```python
# Reduce from leaf clusters to N topics
def reduce_to_n_topics(assignments, target_n):
    # Merge closest clusters until target reached
    # Uses linkage/dendrogram approach
```

---

## Frontend Analysis

### `three-app/src/main.js` (~538 lines)

**Purpose**: Complete 3D visualization in single file.

**Sections to Extract**:

| Lines | Content | New Location |
|-------|---------|--------------|
| 1-27 | Imports, globals, colors | `state/store.js`, `config.js` |
| 28-55 | Data loading | `api/client.js` |
| 57-76 | Topic helpers | `utils/topics.js` |
| 78-102 | Scene init | `scene/SceneCanvas.js` |
| 104-158 | Point cloud creation | `components/PointCloud.js` |
| 160-178 | Color update | `components/PointCloud.js` |
| 180-186 | Level change handler | `state/actions.js` |
| 188-199 | Slider label update | `components/FilterPanel.js` |
| 194-199 | Topic count calc | `utils/topics.js` |
| 202-242 | Legend update | `components/Legend.js` |
| 244-443 | UI creation + CSS | Split to components + `styles.css` |
| 446-470 | Info panel update | `components/Tooltip.js` |
| 472-488 | Detail panel | `components/ConversationDrawer.js` |
| 490-517 | Mouse handlers | `scene/interactions.js` |
| 519-528 | Resize, animate | `scene/SceneCanvas.js` |
| 530-538 | Main entry | `main.js` |

**Key Behaviors to Preserve**:

1. **Camera Settings**:
```javascript
camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 1000);
camera.position.set(0, 0, 30);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
```

2. **Point Material**:
```javascript
new THREE.PointsMaterial({
  size: 0.15,
  vertexColors: true,
  sizeAttenuation: true,
  transparent: true,
  opacity: 0.85,
});
```

3. **Raycaster Threshold**:
```javascript
raycaster.params.Points.threshold = 0.3;
```

4. **Point Scaling**:
```javascript
// Center and normalize to ~20 unit range
const range = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
const scale = 20 / range;
```

5. **Color Palette** (30 colors):
```javascript
const COLORS = [
  0x4285f4, 0xea4335, 0xfbbc04, 0x34a853, 0xff6d01,
  0x46bdc6, 0x7baaf7, 0xf07b72, 0xfcd04f, 0x5bb974,
  // ... 20 more
];
const NOISE_COLOR = 0x333333;
```

---

## Data Files Reference

### `conversations_v2.jsonl`

Current format (one per line):
```json
{
  "id": "chatgpt:abc123",
  "source": "chatgpt",
  "title": "...",
  "card_text": "...",
  "char_count": 1234,
  "turn_count": 5,
  "chunk_count": 1,
  "x": 3.45,
  "y": -2.18,
  "cluster": 5,
  "neighbor_ids": ["claude:xyz", ...]
}
```

**Issues**:
- Missing: `created_at`, `updated_at`, `model`
- `x`, `y` are 2D (also have separate 3D file)
- `cluster` is single level (need multi-level)

### `umap_3d.jsonl`

```json
{"id": "chatgpt:abc123", "x": 3.45, "y": -2.18, "z": 1.02}
```

### `topic_levels.json`

```json
{
  "ids": ["chatgpt:abc123", ...],
  "levels": {
    "10": [0, 0, 1, 2, ...],
    "25": [0, 1, 2, 3, ...],
    "50": [0, 1, 2, 3, ...],
    "leaf": [0, 1, 2, 3, ...]
  },
  "level_order": ["10", "25", "50", "leaf"]
}
```

### `topic_labels.json`

```json
{
  "10": {"0": "Programming", "1": "Writing", ...},
  "25": {"0": "Python/Debugging", ...},
  "50": {...},
  "leaf": {...}
}
```

---

## Raw Export Samples

### ChatGPT (`old_projects/gdpr/chatgpt/conversations.json`)

- 3,606 conversations
- Earliest: 2023-03-15
- Contains: `mapping` tree, `default_model_slug`, timestamps

### Claude (`old_projects/gdpr/claude/conversations.json`)

- 1,549 conversations  
- Earliest: 2024-04-15
- Contains: `chat_messages` array, `summary`, ISO timestamps

### Gemini (`old_projects/gdpr/gemini/MyActivity.json`)

- Activity log format (not conversation threads)
- Contains: `safeHtmlItem` with HTML response
- Title often has "Prompted X" format

---

## Known Issues / Tech Debt

| Issue | Location | Notes |
|-------|----------|-------|
| Timestamps dropped | `extract_cards_v2.py` | Need to preserve in new pipeline |
| Model info dropped | `extract_cards_v2.py` | Available in ChatGPT exports |
| Gemini not processed | All scripts | Need new adapter |
| Single cluster level UI | `main.js` | Slider exists but limited |
| No filtering | `main.js` | Only level slider |
| Hardcoded file paths | All scripts | Need config |
| No error handling | All scripts | Need try/catch |
| No progress reporting | All scripts | Need for UX |

---

## Recommended Extraction Priority

1. **High Value, Low Effort**:
   - UMAP/HDBSCAN parameters (proven to work)
   - Color palette
   - Camera/control settings
   - Raycaster threshold

2. **High Value, Medium Effort**:
   - ChatGPT extraction logic (adapt to SQLite)
   - Legend component logic
   - Topic level switching

3. **Rewrite Rather Than Extract**:
   - File I/O (switch to SQLite)
   - State management (centralize)
   - API layer (new)
