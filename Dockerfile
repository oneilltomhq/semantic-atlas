FROM oneilltom/amp

# Python ML dependencies for embedding pipeline
RUN apt-get update && apt-get install -y python3-pip python3-venv jq && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
RUN pip install --no-cache-dir sentence-transformers umap-learn hdbscan scikit-learn numpy einops

CMD ["amp", "--dangerously-allow-all"]
