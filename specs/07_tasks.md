# Tasks & Milestones

## Milestones Overview

| Milestone | Description | Effort | Dependencies |
|-----------|-------------|--------|--------------|
| M1 | Project scaffolding + DB schema + one importer | 1 day | — |
| M2 | API endpoints + minimal frontend renders points | 1 day | M1 |
| M3 | Full pipeline (embed, reduce, cluster, label) | 1-2 days | M1 |
| M4 | Frontend filtering + legend checkboxes + detail panel | 1 day | M2, M3 |
| M5 | All provider adapters (ChatGPT, Claude, Gemini) | 0.5 day | M1 |
| M6 | Polish: better primitives, performance, packaging | 1 day | M4 |
| M7 | Documentation + deployment + GitHub release | 0.5 day | M6 |

**Total estimated effort**: 5-7 days

---

## Milestone 1: Foundation

### T1.1: Initialize repository structure
**Description**: Set up monorepo with backend and frontend directories.

**Inputs**: None  
**Outputs**:
- `/backend/` with `pyproject.toml`, basic structure
- `/frontend/` with `package.json`, Vite config
- `/specs/` (already exists)
- `Makefile` with placeholder commands
- `.gitignore`
- `README.md` (placeholder)

**Acceptance Criteria**:
- [ ] `cd backend && pip install -e .` works
- [ ] `cd frontend && pnpm install && pnpm dev` works
- [ ] Empty pages load without errors

**Effort**: S (30 min)

---

### T1.2: Create SQLite schema
**Description**: Implement database schema from `02_data_model.md`.

**Inputs**: Schema DDL from spec  
**Outputs**:
- `/backend/db/schema.py` with SQLAlchemy models
- `/backend/db/connection.py` with DB setup
- Schema creation command

**Acceptance Criteria**:
- [ ] `make reset-db` creates fresh database
- [ ] All tables exist with correct columns
- [ ] `schema_version` table has version 1

**Effort**: S (1 hour)

---

### T1.3: Implement ChatGPT adapter
**Description**: First provider adapter following `03_provider_adapters.md`.

**Inputs**: 
- Spec from `03_provider_adapters.md`
- Sample fixture from `legacy/old_projects/gdpr/chatgpt/conversations.json`

**Outputs**:
- `/backend/adapters/base.py` with abstract interface
- `/backend/adapters/chatgpt.py` with full implementation
- `/fixtures/chatgpt_sample.json` (minimal, redacted)

**Acceptance Criteria**:
- [ ] Adapter detects ChatGPT export correctly
- [ ] Parses conversations with correct field mapping
- [ ] Extracts messages in order with roles normalized
- [ ] Handles edge cases (empty, branched, missing title)
- [ ] Unit tests pass

**Effort**: M (2-3 hours)

**Legacy Reference**: `legacy/scripts/extract_cards_v2.py` lines 50-120

---

### T1.4: Implement import command
**Description**: CLI command to import exports into SQLite.

**Inputs**: Adapter output  
**Outputs**:
- `/backend/cli.py` or `/backend/pipeline/runner.py`
- `semantic-atlas import --path <dir>` command

**Acceptance Criteria**:
- [ ] `semantic-atlas import --path ./fixtures/chatgpt_sample.json` works
- [ ] Conversations inserted into DB
- [ ] Messages inserted into DB
- [ ] Import run recorded in `import_runs`
- [ ] Re-import updates existing records (idempotent)

**Effort**: M (2 hours)

---

## Milestone 2: API + Minimal Frontend

### T2.1: FastAPI application skeleton
**Description**: Basic FastAPI app with health endpoint.

**Inputs**: None  
**Outputs**:
- `/backend/api/main.py` with app factory
- `/backend/api/routes/health.py`
- CORS configuration

**Acceptance Criteria**:
- [ ] `make serve` starts server on port 8000
- [ ] `GET /health` returns `{"status": "ok"}`
- [ ] `/docs` shows Swagger UI
- [ ] CORS allows localhost:5173

**Effort**: S (30 min)

---

### T2.2: Implement core API endpoints
**Description**: Endpoints needed for visualization.

**Inputs**: Spec from `05_api.md`  
**Outputs**:
- `GET /stats`
- `GET /conversations`
- `GET /conversations/{id}`
- `GET /points`
- `GET /topics`

**Acceptance Criteria**:
- [ ] Each endpoint returns correct schema
- [ ] Query parameters work (provider, after, before, level)
- [ ] Pagination works for `/conversations`
- [ ] 404 returned for missing conversation

**Effort**: M (3 hours)

---

### T2.3: Frontend scaffold with Three.js
**Description**: Basic Three.js scene that can render points.

**Inputs**: None  
**Outputs**:
- `/frontend/src/main.js` entry point
- `/frontend/src/scene/SceneCanvas.js`
- `/frontend/src/api/client.js`
- Basic HTML/CSS

**Acceptance Criteria**:
- [ ] `pnpm dev` shows 3D scene
- [ ] WebGPU renderer initializes (or WebGL2 fallback)
- [ ] Camera controls work (orbit, zoom, pan)
- [ ] Background color correct

**Effort**: S (1 hour)

**Legacy Reference**: `legacy/three-app/src/main.js` lines 78-102

---

### T2.4: Render points from API
**Description**: Fetch points and render as 3D cloud.

**Inputs**: `/points` endpoint  
**Outputs**:
- `/frontend/src/components/PointCloud.js`
- Integration with scene

**Acceptance Criteria**:
- [ ] Points load from API on startup
- [ ] All points visible in scene
- [ ] Colors match topic assignment
- [ ] Points centered and scaled appropriately

**Effort**: M (2 hours)

**Legacy Reference**: `legacy/three-app/src/main.js` lines 104-178

---

## Milestone 3: Pipeline

### T3.1: Embedding generation
**Description**: Generate embeddings for all conversations.

**Inputs**: 
- Conversations from DB
- Spec from `04_pipeline.md`

**Outputs**:
- `/backend/pipeline/embed.py`
- `semantic-atlas embed` command
- Embeddings stored in DB

**Acceptance Criteria**:
- [ ] Command runs without errors
- [ ] All conversations get embeddings
- [ ] Model name/version recorded
- [ ] Incremental: skips already-embedded
- [ ] `--force` flag recomputes all

**Effort**: M (2-3 hours)

**Legacy Reference**: `legacy/scripts/embed_and_cluster_v2.py` lines 30-100

---

### T3.2: UMAP dimensionality reduction
**Description**: Project embeddings to 3D coordinates.

**Inputs**: Embeddings from DB  
**Outputs**:
- `/backend/pipeline/reduce.py`
- `semantic-atlas reduce` command
- Projections stored in DB

**Acceptance Criteria**:
- [ ] Command runs without errors
- [ ] All conversations get x, y, z coordinates
- [ ] Parameters recorded in `pipeline_runs`
- [ ] Reproducible with same random_state

**Effort**: S (1-2 hours)

**Legacy Reference**: `legacy/scripts/embed_and_cluster_v2.py` lines 100-150

---

### T3.3: HDBSCAN clustering
**Description**: Cluster conversations by semantic similarity.

**Inputs**: Embeddings from DB  
**Outputs**:
- `/backend/pipeline/cluster.py`
- `semantic-atlas cluster` command
- Cluster assignments in DB

**Acceptance Criteria**:
- [ ] Command runs without errors
- [ ] All conversations assigned to clusters (or -1 noise)
- [ ] Multiple hierarchy levels generated
- [ ] Parameters recorded

**Effort**: M (2 hours)

**Legacy Reference**: `legacy/scripts/embed_and_cluster_v2.py` lines 150-200

---

### T3.4: Topic labeling
**Description**: Generate human-readable labels for clusters.

**Inputs**: 
- Cluster assignments from DB
- Conversation text for sampling

**Outputs**:
- `/backend/pipeline/label.py`
- `semantic-atlas label` command
- Labels in `topics` table

**Acceptance Criteria**:
- [ ] Command runs without errors
- [ ] All topics get labels
- [ ] TF-IDF strategy works without external API
- [ ] Labels are reasonably descriptive

**Effort**: M (2 hours)

**Legacy Reference**: `legacy/scripts/generate_cluster_labels.py`

---

### T3.5: Full pipeline command
**Description**: Single command to run all stages.

**Inputs**: Raw export path  
**Outputs**:
- `semantic-atlas pipeline --path <dir>` command

**Acceptance Criteria**:
- [ ] Runs all stages in order
- [ ] Handles errors gracefully
- [ ] Outputs summary at end

**Effort**: S (30 min)

---

## Milestone 4: Frontend Features

### T4.1: Legend with checkboxes
**Description**: Topic list with visibility toggles.

**Inputs**: `/topics` endpoint  
**Outputs**:
- `/frontend/src/components/Legend.js`

**Acceptance Criteria**:
- [ ] All topics displayed with color swatch
- [ ] Counts shown per topic
- [ ] Checkbox toggles point visibility
- [ ] "All" / "None" buttons work
- [ ] Unclustered (-1) shown at bottom

**Effort**: M (2 hours)

**Legacy Reference**: `legacy/three-app/src/main.js` lines 202-242

---

### T4.2: Hover tooltip
**Description**: Show info on point hover.

**Inputs**: Raycaster intersection  
**Outputs**:
- `/frontend/src/components/Tooltip.js`

**Acceptance Criteria**:
- [ ] Tooltip appears on hover
- [ ] Shows title, provider, date, topic
- [ ] Cursor changes to pointer
- [ ] Disappears when not hovering

**Effort**: S (1 hour)

**Legacy Reference**: `legacy/three-app/src/main.js` lines 446-470, 490-511

---

### T4.3: Conversation detail drawer
**Description**: Side panel with full conversation.

**Inputs**: `/conversations/{id}` endpoint  
**Outputs**:
- `/frontend/src/components/ConversationDrawer.js`

**Acceptance Criteria**:
- [ ] Opens on point click
- [ ] Fetches full conversation from API
- [ ] Displays all messages with role styling
- [ ] Close button works
- [ ] Click outside closes (optional)

**Effort**: M (2 hours)

**Legacy Reference**: `legacy/three-app/src/main.js` lines 472-488

---

### T4.4: Filter panel
**Description**: Additional filter controls.

**Inputs**: State management  
**Outputs**:
- `/frontend/src/components/FilterPanel.js`

**Acceptance Criteria**:
- [ ] Topic level slider works
- [ ] Provider checkboxes filter points
- [ ] Date range picker filters points (optional for M4)
- [ ] Filters update point cloud reactively

**Effort**: M (2 hours)

---

## Milestone 5: All Providers

### T5.1: Claude adapter
**Description**: Implement Claude provider adapter.

**Inputs**: Spec from `03_provider_adapters.md`  
**Outputs**:
- `/backend/adapters/claude.py`
- `/fixtures/claude_sample.json`

**Acceptance Criteria**:
- [ ] Detects Claude export correctly
- [ ] Parses conversations with correct mapping
- [ ] All unit tests pass

**Effort**: S (1-2 hours)

---

### T5.2: Gemini adapter
**Description**: Implement Gemini provider adapter.

**Inputs**: Spec from `03_provider_adapters.md`  
**Outputs**:
- `/backend/adapters/gemini.py`
- `/fixtures/gemini_sample.json`

**Acceptance Criteria**:
- [ ] Detects Gemini export correctly
- [ ] Groups activities into conversations
- [ ] Handles HTML content stripping
- [ ] All unit tests pass

**Effort**: M (2 hours)

---

## Milestone 6: Polish

### T6.1: Upgrade to InstancedMesh rendering
**Description**: Replace Points with InstancedMesh for better visuals.

**Inputs**: Current PointCloud component  
**Outputs**:
- Updated `/frontend/src/components/PointCloud.js`

**Acceptance Criteria**:
- [ ] Points render as small 3D spheres/icosahedrons
- [ ] Performance still 60fps at 10k points
- [ ] Raycasting still works for picking

**Effort**: M (2-3 hours)

---

### T6.2: Performance optimization
**Description**: Ensure smooth experience at scale.

**Inputs**: Profiling results  
**Outputs**:
- Optimized code paths

**Acceptance Criteria**:
- [ ] Initial load < 2 seconds
- [ ] Filter updates < 100ms
- [ ] Consistent 60fps during interaction

**Effort**: M (2 hours)

---

### T6.3: Error handling + loading states
**Description**: Handle API errors and loading gracefully.

**Inputs**: All components  
**Outputs**:
- Loading spinners
- Error messages
- Retry logic

**Acceptance Criteria**:
- [ ] Loading indicator while fetching
- [ ] Graceful error display if API down
- [ ] No uncaught exceptions

**Effort**: S (1 hour)

---

## Milestone 7: Release

### T7.1: Write README
**Description**: Comprehensive project documentation.

**Inputs**: All specs  
**Outputs**:
- `/README.md`

**Acceptance Criteria**:
- [ ] Clear project description
- [ ] Screenshots/GIF demo
- [ ] Installation instructions
- [ ] Usage guide
- [ ] Contributing section

**Effort**: S (1 hour)

---

### T7.2: Add PRIVACY.md
**Description**: Document privacy guarantees.

**Inputs**: Privacy decisions  
**Outputs**:
- `/docs/PRIVACY.md`

**Acceptance Criteria**:
- [ ] Explains local-only processing
- [ ] Documents data storage locations
- [ ] Instructions to delete all data

**Effort**: S (30 min)

---

### T7.3: Package for distribution
**Description**: Make it easy for users to run.

**Inputs**: Working application  
**Outputs**:
- Install script or instructions
- Optional: Docker setup

**Acceptance Criteria**:
- [ ] User can clone and run in < 5 minutes
- [ ] Dependencies install cleanly
- [ ] Works on macOS and Linux

**Effort**: M (2 hours)

---

### T7.4: Create GitHub release
**Description**: First public release.

**Inputs**: Everything  
**Outputs**:
- Tagged release on GitHub
- Release notes

**Acceptance Criteria**:
- [ ] v0.1.0 tag created
- [ ] Release notes summarize features
- [ ] LICENSE file present

**Effort**: S (30 min)

---

## Task Execution Order

Recommended parallel tracks:

```
Week 1:
├── Track A (Backend)
│   ├── T1.1 → T1.2 → T1.3 → T1.4
│   ├── T2.1 → T2.2
│   └── T3.1 → T3.2 → T3.3 → T3.4 → T3.5
│
└── Track B (Frontend) [after T2.2]
    ├── T2.3 → T2.4
    └── T4.1 → T4.2 → T4.3 → T4.4

Week 2:
├── T5.1, T5.2 (parallel)
├── T6.1 → T6.2 → T6.3
└── T7.1 → T7.2 → T7.3 → T7.4
```

---

## Definition of Done (per PR)

- [ ] Code follows project conventions
- [ ] Unit tests for new functionality
- [ ] No linting errors
- [ ] Works with sample fixtures
- [ ] Spec updated if behavior differs
- [ ] Readme updated if user-facing
