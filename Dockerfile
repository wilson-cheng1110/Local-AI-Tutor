FROM python:3.11-slim

# System deps for numpy/scipy wheels, curl for healthchecks, cloudflared for public tunnels
RUN apt-get update && \
    apt-get install -y --no-install-recommends gcc g++ curl && \
    ARCH=$(dpkg --print-architecture) && \
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}.deb" -o /tmp/cloudflared.deb && \
    dpkg -i /tmp/cloudflared.deb && rm /tmp/cloudflared.deb && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Toggle CUDA support for PyTorch embeddings (set to "cpu" for smaller image ~2.6GB, "cu124" for GPU ~8GB)
ARG TORCH_VARIANT=cpu

# Install PyTorch with selected variant, then remaining dependencies
COPY requirements.txt .
RUN if [ "$TORCH_VARIANT" = "cpu" ]; then \
      pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu; \
    fi && \
    pip install --no-cache-dir -r requirements.txt

# Pre-download sentence-transformers model at build time (~80MB)
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('all-MiniLM-L6-v2')"

# Copy project files
COPY . .
RUN chmod +x docker-entrypoint.sh && \
    mkdir -p uploads data

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:5000/ || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]
