# Semantic Atlas

3D visualization of your AI conversation history using WebGPU, clustered via BERTopic embeddings.

Import your ChatGPT, Claude, or Gemini GDPR exports. Conversations are embedded, clustered by topic, and rendered as an explorable 3D point cloud where semantic similarity equals spatial proximity. All processing happens locally.

## Features

- **Reproducible NLP pipeline**: GDPR exports → embeddings → UMAP → HDBSCAN clustering
- **Interactive WebGPU/Three.js explorer** with topic filtering and semantic navigation
- **Local-only processing**: no data leaves your machine; public demo uses sanitized data

## Repository Structure

```
scripts/          Python NLP pipeline (embedding, clustering, topic labeling)
three-app/        Three.js + WebGPU 3D visualization (Vite)
projects-app/     Project explorer app (Vite)
specs/            Architecture and design specifications
Dockerfile        Container for pipeline execution
```

## Tech Stack

| Layer | Technology |
|-------|------------|
| Pipeline | Python, sentence-transformers, UMAP, HDBSCAN, BERTopic |
| Frontend | Three.js, WebGPU, Vite |
| Data | JSONL, NumPy arrays, SQLite |

## Getting Started

### Pipeline

The Python scripts in `scripts/` process raw GDPR exports through embedding and clustering:

```bash
python scripts/embed_and_cluster_v2.py
python scripts/generate_cluster_labels.py
```

### Three.js Explorer

```bash
cd three-app
pnpm install
pnpm dev
```

### Projects App

```bash
cd projects-app
pnpm install
pnpm dev
```

## Status

Work in progress — the pipeline and visualizations are functional but the project is being restructured from an earlier prototype.
