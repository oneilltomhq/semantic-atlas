# Repository Layout & Artifact Contracts

## Top-Level Structure

```
semantic-atlas/
├── backend/                 # Python: FastAPI server + pipeline
│   ├── adapters/           # Provider-specific importers
│   │   ├── __init__.py
│   │   ├── base.py         # Abstract adapter interface
│   │   ├── chatgpt.py
│   │   ├── claude.py
│   │   └── gemini.py
│   ├── pipeline/           # Processing steps
│   │   ├── __init__.py
│   │   ├── embed.py        # Embedding generation
│   │   ├── cluster.py      # UMAP + HDBSCAN
│   │   ├── label.py        # Topic labeling
│   │   └── runner.py       # Orchestration
│   ├── api/                # FastAPI routes
│   │   ├── __init__.py
│   │   ├── main.py         # App factory
│   │   ├── routes/
│   │   │   ├── conversations.py
│   │   │   ├── points.py
│   │   │   ├── topics.py
│   │   │   ├── pipeline.py
│   │   │   └── health.py
│   │   └── schemas.py      # Pydantic models
│   ├── db/
│   │   ├── __init__.py
│   │   ├── schema.py       # SQLAlchemy models
│   │   ├── migrations/     # Schema migrations
│   │   └── connection.py
│   ├── config.py           # Settings (paths, model choices)
│   ├── requirements.txt
│   └── pyproject.toml
│
├── frontend/               # Three.js/WebGPU app
│   ├── src/
│   │   ├── main.js         # Entry point
│   │   ├── api/            # Backend client
│   │   ├── scene/          # Three.js setup
│   │   ├── components/     # UI components
│   │   │   ├── PointCloud.js
│   │   │   ├── Legend.js
│   │   │   ├── FilterPanel.js
│   │   │   ├── ConversationDrawer.js
│   │   │   └── Tooltip.js
│   │   └── state/          # App state
│   ├── public/
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
│
├── specs/                  # This directory
│   ├── 00_overview.md
│   ├── 01_repository_layout.md
│   ├── ...
│
├── fixtures/               # Test data (redacted samples)
│   ├── chatgpt_sample.json
│   ├── claude_sample.json
│   └── gemini_sample.json
│
├── legacy/                 # Original experimental code (gitignored)
│
├── .gitignore
├── README.md
├── Makefile                # Dev commands
└── docker-compose.yml      # Optional containerization
```

## User Data Directory

User data lives outside the repo in a configurable location:

```
~/.semantic-atlas/                    # Default; configurable via SEMANTIC_ATLAS_DATA_DIR
├── config.yaml                     # User preferences
├── semantic_atlas.db                 # SQLite database
├── imports/                        # Raw export archives (source of truth)
│   ├── chatgpt/
│   │   └── 2024-01-15_export/     # Timestamped import
│   │       └── conversations.json
│   ├── claude/
│   │   └── 2024-02-01_export/
│   │       └── conversations.json
│   └── gemini/
│       └── 2024-02-10_export/
│           └── MyActivity.json
├── embeddings/                     # Computed embeddings
│   └── v1/
│       └── embeddings.npy          # (conversation_id → vector)
└── logs/
    └── pipeline.log
```

## Data Artifacts Contract

### After Import Stage

| Artifact | Location | Format | Description |
|----------|----------|--------|-------------|
| Raw exports | `~/.semantic-atlas/imports/{provider}/` | Provider-native JSON | Untouched copies for provenance |
| Conversations | `semantic_atlas.db` → `conversations` | SQLite table | Normalized metadata |
| Messages | `semantic_atlas.db` → `messages` | SQLite table | All messages with timestamps |
| Import run | `semantic_atlas.db` → `import_runs` | SQLite table | Audit log |

### After Embedding Stage

| Artifact | Location | Format | Description |
|----------|----------|--------|-------------|
| Embeddings | `semantic_atlas.db` → `embeddings` | SQLite BLOB or separate `.npy` | One vector per conversation |
| Embedding config | `semantic_atlas.db` → `pipeline_runs` | SQLite table | Model name, version, params |

### After Clustering Stage

| Artifact | Location | Format | Description |
|----------|----------|--------|-------------|
| UMAP coords | `semantic_atlas.db` → `projections` | SQLite table | x, y, z per conversation |
| Cluster assignments | `semantic_atlas.db` → `cluster_assignments` | SQLite table | cluster_id per conversation per level |
| Topic labels | `semantic_atlas.db` → `topics` | SQLite table | label per cluster |
| Cluster config | `semantic_atlas.db` → `pipeline_runs` | SQLite table | UMAP/HDBSCAN params |

## .gitignore

```gitignore
# User data (never commit)
~/.semantic-atlas/

# Legacy reference (kept locally only)
legacy/

# Python
__pycache__/
*.pyc
.venv/
*.egg-info/

# Node
node_modules/
dist/

# IDE
.vscode/
.idea/

# Env
.env
.env.local

# Embeddings and models (large files)
*.npy
*.pkl
models/
```

## Dev Commands (Makefile)

```makefile
# Backend
install-backend:
	cd backend && pip install -e .

serve:
	cd backend && uvicorn api.main:app --reload --port 8000

# Pipeline
import-chatgpt:
	cd backend && python -m pipeline.runner import --provider chatgpt --path $(PATH)

run-pipeline:
	cd backend && python -m pipeline.runner full

# Frontend  
install-frontend:
	cd frontend && pnpm install

dev:
	cd frontend && pnpm dev

build:
	cd frontend && pnpm build

# Full stack
dev-all:
	make serve & make dev

# Data management
reset-db:
	rm -f ~/.semantic-atlas/semantic_atlas.db
	cd backend && python -m db.schema create

nuke:
	rm -rf ~/.semantic-atlas/
```

## Legacy Reference Mapping

| New Location | Legacy Reference | Notes |
|--------------|------------------|-------|
| `backend/adapters/chatgpt.py` | `legacy/scripts/extract_cards_v2.py` lines 50-120 | Extraction logic |
| `backend/adapters/claude.py` | `legacy/scripts/extract_cards_v2.py` lines 120-180 | Extraction logic |
| `backend/pipeline/embed.py` | `legacy/scripts/embed_and_cluster_v2.py` lines 1-100 | Embedding generation |
| `backend/pipeline/cluster.py` | `legacy/scripts/embed_and_cluster_v2.py` lines 100-200 | UMAP + HDBSCAN |
| `backend/pipeline/label.py` | `legacy/scripts/generate_cluster_labels.py` | Topic labeling |
| `frontend/src/components/PointCloud.js` | `legacy/three-app/src/main.js` lines 104-178 | Point rendering |
| `frontend/src/components/Legend.js` | `legacy/three-app/src/main.js` lines 202-242 | Legend UI |
