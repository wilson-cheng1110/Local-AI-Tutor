#!/bin/sh
set -eu

# Install required models explicitly; startup never downloads multi-GB models.
echo "Starting Local AI Tutor. Configure/install Ollama models separately."
exec python app.py
