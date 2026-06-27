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
    SEMANTIC_ATLAS_DATA=/app/data

CMD ["sh", "-c", "python scripts/extract_cards_v2.py && \
                  python scripts/embed_and_cluster_v2.py && \
                  python scripts/bertopic_hierarchy.py"]
