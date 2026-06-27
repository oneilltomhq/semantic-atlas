# Semantic Atlas

A 3D map of your AI conversation history. Bring your ChatGPT and Claude exports;
they're embedded, clustered by topic, and rendered as an explorable point cloud
where things you talked about cluster together in space.

**Everything runs locally. Your conversations never leave your machine.**

> **Status:** the full flow — export → embed → cluster → topics → 3D viewer —
> works end-to-end. `run.sh` publishes the viewer's data automatically.

---

## 1. Export your data

You'll request an export from each provider. Both email you a download link
(usually within minutes to a few hours).

**ChatGPT**
1. Settings → **Data controls** → **Export data** → confirm
2. Wait for the email, download the `.zip`

**Claude**
1. Settings → **Privacy** → **Export data** → confirm
2. Wait for the email, download the `.zip`

You can use one provider or both.

## 2. Drop the zips in

Put the downloaded archives — **as-is, no unzipping** — into the `imports/` folder:

```
imports/
├── chatgpt-export.zip
└── claude-export.zip
```

Filenames don't matter and you can drop several (exports sometimes arrive split
into multiple zips) — the importer reads them directly and detects which provider
each one is. Re-importing the same data is safe: conversations are deduplicated,
and newer exports update existing ones.

## 3. Run the pipeline

```bash
./run.sh
```

This embeds every conversation, clusters them into topics, and writes the
visualization data into `data/`. First run downloads the embedding model
(~hundreds of MB) and takes a few minutes for ~5k conversations.

`run.sh` uses [uv](https://docs.astral.sh/uv) to set up the right Python version
and dependencies automatically — you don't manage a virtualenv yourself. Install
uv once (`curl -LsSf https://astral.sh/uv/install.sh | sh`) and you're set.

**Don't want to touch Python at all?** Run the whole pipeline in a container instead:

```bash
docker compose up pipeline
```

Same inputs (`imports/`), same outputs (`data/`), zero local Python setup.

**Got a slow laptop?** Embedding is the one heavy step (~50 min on CPU for ~3k
conversations). If you have a [Modal](https://modal.com) account, offload just
that step to a GPU (~1–2 min):

```bash
uv run --with modal python scripts/embed_modal.py   # GPU-embed into the cache
./run.sh                                             # rest runs locally, embeddings already cached
```

Embeddings are cached by content, so this is a one-time cost — re-running after
adding a new export only embeds the new conversations.

<details>
<summary>What <code>run.sh</code> does under the hood</summary>

```bash
python scripts/extract_cards_v2.py     # imports/*.zip  → data/cards_v2.jsonl
python scripts/embed_and_cluster_v2.py # cards          → embeddings + clusters
python scripts/bertopic_hierarchy.py   # embeddings     → topics + 3D coords
cp data/{umap_3d.jsonl,topic_levels.json,topic_labels.json,cards_v2.jsonl} \
   three-app/public/data/              # publish the 4 files the viewer fetches
```
</details>

## 4. Explore

```bash
cd three-app
pnpm install
pnpm dev
```

Open the printed URL. Drag to orbit, scroll to zoom, use the slider to move
between broad themes and fine-grained topics, click a point to read the conversation.

---

## Requirements

- **[uv](https://docs.astral.sh/uv)** — handles Python and all pipeline deps for you
  (or **Docker**, if you'd rather not install Python tooling at all)
- **Node + pnpm** for the viewer
- ~2 GB free disk for the embedding model and intermediate data

You don't manage a virtualenv by hand — `run.sh` calls `uv`, which installs the
correct Python version and dependencies from the lockfile on first run.

<details>
<summary>Prefer a plain pip virtualenv?</summary>

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

This works but is more fragile — you're responsible for having a compatible
Python, and some deps (torch, hdbscan) can be fiddly to build. uv or Docker
avoid those headaches.
</details>

## Privacy

- Your raw exports stay in `imports/` and are **never committed** (gitignored).
- All embedding and clustering runs on your machine. No API calls, no uploads.
- Topic labelling uses local heuristics by default. An optional LLM labelling
  mode exists but is off unless you supply your own API key.

## Supported providers

| Provider | Export source | Status |
|----------|---------------|--------|
| ChatGPT  | Settings → Data controls → Export | ✅ |
| Claude   | Settings → Privacy → Export | ✅ |

(Gemini and others may come later — not supported today.)
