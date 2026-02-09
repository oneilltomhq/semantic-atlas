# Semantic Atlas — Project Overview

## Vision

**Semantic Atlas** is a privacy-first, open-source tool that lets users visualize and explore their AI conversation history in an interactive 3D space. Users bring their own GDPR/data exports from ChatGPT, Claude, and Gemini — all processing happens locally.

> "Your conversations. Your machine. Your insights."

## Product Definition

A local-first 3D atlas of AI conversations built from personal data exports. Conversations are embedded, clustered by topic, and rendered as an explorable point cloud where semantic similarity = spatial proximity.

## Goals (Must Ship for v1)

- [ ] Import ChatGPT, Claude, and Gemini data exports
- [ ] Normalize to a common conversation/message model with full metadata (timestamps, provider, model)
- [ ] Generate embeddings and cluster conversations by topic (BERTopic: UMAP + HDBSCAN)
- [ ] Visualize as performant 3D point cloud (WebGPU/Three.js)
- [ ] Filter by provider, date range, and topic
- [ ] Legend with checkboxes to toggle topic visibility
- [ ] Click-to-inspect conversation details

## Non-Goals (Explicit)

- No cloud processing — everything runs locally
- No account system or authentication
- No remote telemetry by default
- Not a general-purpose vector database
- Not a hosted SaaS product
- No real-time sync with AI providers

## User Stories

| # | As a... | I want to... | So that... | Acceptance Criteria |
|---|---------|--------------|------------|---------------------|
| 1 | User | Import my ChatGPT export | I can see my conversations | Import completes, conversation count shown |
| 2 | User | See my conversations as 3D points | I can explore visually | Points render, can orbit/zoom |
| 3 | User | Hover over a point | I can preview the conversation | Tooltip shows title, date, provider |
| 4 | User | Click a point | I can read full conversation | Detail panel opens with messages |
| 5 | User | Filter by date range | I can focus on a time period | Points update to show only matching |
| 6 | User | Filter by provider | I can compare ChatGPT vs Claude usage | Color/visibility updates |
| 7 | User | Toggle topics in legend | I can focus on specific themes | Unchecked topics hidden |
| 8 | User | See topic labels | I understand what clusters mean | Legend shows human-readable labels |
| 9 | User | Delete all my data | I maintain privacy control | Clear command removes DB + artifacts |
| 10 | User | Re-run clustering | I can adjust topic granularity | Pipeline re-runs with new params |

## Privacy & Security Guarantees

1. **Local-only processing**: No data leaves the user's machine unless explicitly exported
2. **No network calls**: Embedding models run locally (or user explicitly opts into API)
3. **Data location**: All data stored in `~/.semantic-atlas/` (configurable)
4. **Full deletion**: Single command to remove all data and derived artifacts
5. **No telemetry**: Zero analytics or tracking by default
6. **Logs**: Content is redacted from logs by default

## Supported Platforms

- macOS (Apple Silicon + Intel)
- Linux (x64)
- Windows (x64) — best effort

## Technology Stack

| Layer | Technology |
|-------|------------|
| Data Storage | SQLite + flat files for raw exports |
| Backend API | Python + FastAPI |
| Pipeline | Python (sentence-transformers, UMAP, HDBSCAN, BERTopic) |
| Frontend | Three.js + WebGPU + Vite |
| Embeddings | Local model (e.g., all-MiniLM-L6-v2) |

## Definition of Done (v1)

- [ ] Can import exports from all 3 providers
- [ ] 3D visualization renders 5k+ points at 60fps
- [ ] All filtering works (provider, date, topic)
- [ ] Legend toggles work
- [ ] Conversation detail panel works
- [ ] README with setup instructions
- [ ] Works on macOS and Linux

## Legacy Reference Map

The original experimental implementation exists in `legacy/` (gitignored in new repo):

| Legacy Path | Contains | Reuse Status |
|-------------|----------|--------------|
| `legacy/scripts/extract_cards_v2.py` | Conversation extraction logic | Reference for adapter patterns |
| `legacy/scripts/embed_and_cluster_v2.py` | Embedding + UMAP + HDBSCAN pipeline | Reference for pipeline params |
| `legacy/scripts/generate_cluster_labels.py` | Topic labeling via LLM | Reference for labeling approach |
| `legacy/three-app/src/main.js` | Full Three.js visualization (~540 lines) | Reference for rendering, UI, interactions |
| `legacy/data/*.jsonl` | Processed outputs | Reference for data shapes |
| `legacy/old_projects/gdpr/` | Raw GDPR exports (ChatGPT, Claude, Gemini) | Test fixtures |

## JSON Resume Entry

```json
{
  "name": "Semantic Atlas",
      "description": "Open-source tool to visualize and explore your AI conversation history in 3D — bring your own ChatGPT, Claude, or Gemini exports",
  "highlights": [
    "Privacy-first: all processing runs locally, no data leaves your machine",
    "Supports ChatGPT, Claude, and Gemini data exports", 
    "Interactive WebGPU 3D explorer with topic clustering and semantic navigation",
    "Built with BERTopic (UMAP + HDBSCAN), Three.js, Python, FastAPI"
  ],
  "keywords": ["open-source", "privacy", "LLM", "data visualization", "Three.js", "WebGPU", "BERTopic", "Python", "NLP"],
  "url": "https://github.com/USERNAME/semantic-atlas",
  "type": "application"
}
```
