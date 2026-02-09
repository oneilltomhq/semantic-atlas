# Semantic Atlas Specifications

This directory contains the complete specifications for rebuilding Semantic Atlas as a clean, production-ready open-source tool.

## Document Index

| # | Document | Purpose |
|---|----------|---------|
| [00](00_overview.md) | **Overview** | Vision, goals, non-goals, user stories, JSON resume entry |
| [01](01_repository_layout.md) | **Repository Layout** | Directory structure, artifact contracts, dev commands |
| [02](02_data_model.md) | **Data Model** | Canonical entities, SQLite schema, normalization rules |
| [03](03_provider_adapters.md) | **Provider Adapters** | ChatGPT, Claude, Gemini import specifications |
| [04](04_pipeline.md) | **Pipeline** | Embed, reduce, cluster, label stages with configs |
| [05](05_api.md) | **Backend API** | FastAPI endpoints, request/response schemas |
| [06](06_frontend.md) | **Frontend** | Three.js components, UX, state management |
| [07](07_tasks.md) | **Tasks & Milestones** | Executable task breakdown with acceptance criteria |
| [08](08_privacy.md) | **Privacy & Security** | Data handling, network policy, deletion |
| [09](09_legacy_reference.md) | **Legacy Reference** | Map of existing code to reuse/adapt |
| — | [README.md](README.md) | This index file |

## Quick Start for Agents

To implement Semantic Atlas:

1. **Read specs in order** (00 → 09) to understand the full picture
2. **Start with Milestone 1** tasks in [07_tasks.md](07_tasks.md)
3. **Reference legacy code** via [09_legacy_reference.md](09_legacy_reference.md)
4. **Check acceptance criteria** before marking tasks complete

## Key Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Storage | SQLite | Simple, portable, supports queries |
| Embeddings | Local (sentence-transformers) | Privacy-first, no API needed |
| API | FastAPI | Fast, typed, OpenAPI docs |
| Frontend | Three.js + WebGPU | Modern, performant 3D |
| State | Minimal vanilla JS | Simplicity, no framework overhead |

## Estimated Effort

| Phase | Effort |
|-------|--------|
| Foundation (M1) | 1 day |
| API + Minimal Frontend (M2) | 1 day |
| Full Pipeline (M3) | 1-2 days |
| Frontend Features (M4) | 1 day |
| All Providers (M5) | 0.5 day |
| Polish (M6) | 1 day |
| Documentation + Release (M7) | 0.5 day |
| **Total** | **5-7 days** |

## How to Use These Specs

### For AI Agents
Each spec is designed to be self-contained enough for implementation. When starting a task:
1. Read the relevant spec section
2. Check the legacy reference for existing code
3. Implement following the acceptance criteria
4. Test with sample fixtures

### For Humans
These specs can be shared with collaborators or used as architecture documentation. They're written to be readable without deep context.

## Updating Specs

If implementation differs from spec:
1. Update the spec to match reality
2. Document the reason for the change
3. Keep specs as source of truth for architecture
