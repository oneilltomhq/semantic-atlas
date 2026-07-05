# Slim image for running the pipeline without any local Python setup.
# Build context is the repo root. imports/ and data/ are mounted at runtime
# (see docker-compose.yml), so your conversation data is never baked into the image.
FROM python:3.12-slim

# build-essential is needed to compile hdbscan; git for model code fetches.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY scripts/ ./scripts/

ENV SEMANTIC_ATLAS_IMPORTS=/app/imports \
    SEMANTIC_ATLAS_DATA=/app/data \
    SEMANTIC_ATLAS_VIEWER_DATA=/app/viewer-data

# After the pipeline, publish the four files the Vite viewer fetches into the
# viewer-data mount (see docker-compose.yml: three-app/public/data).
CMD ["sh", "-c", "python scripts/extract_cards_v2.py && \
                  python scripts/embed_and_cluster_v2.py && \
                  python scripts/bertopic_hierarchy.py && \
                  mkdir -p \"$SEMANTIC_ATLAS_VIEWER_DATA\" && \
                  for f in umap_3d.jsonl topic_levels.json topic_labels.json cards_v2.jsonl; do \
                    cp \"$SEMANTIC_ATLAS_DATA/$f\" \"$SEMANTIC_ATLAS_VIEWER_DATA/$f\"; \
                  done"]
