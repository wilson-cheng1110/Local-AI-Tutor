#!/bin/bash
set -e

OLLAMA_URL="${OLLAMA_BASE_URL:-http://ollama:11434}"

echo "==> Waiting for Ollama at $OLLAMA_URL ..."
until curl -sf "$OLLAMA_URL/api/tags" > /dev/null 2>&1; do
    sleep 2
done
echo "==> Ollama is ready."

# Pull models if not already present
pull_if_missing() {
    local model="$1"
    if ! curl -sf "$OLLAMA_URL/api/tags" | python -c "import sys,json; tags=json.load(sys.stdin); models=[m['name'].split(':')[0] for m in tags.get('models',[])]; sys.exit(0 if '$model' in models else 1)" 2>/dev/null; then
        echo "==> Pulling $model (this may take a while on first run) ..."
        curl -sf "$OLLAMA_URL/api/pull" -d "{\"name\": \"$model\"}" | while read -r line; do
            status=$(echo "$line" | python -c "import sys,json; print(json.load(sys.stdin).get('status',''))" 2>/dev/null || true)
            [ -n "$status" ] && echo "    $model: $status"
        done
        echo "==> $model pulled."
    else
        echo "==> $model already available."
    fi
}

pull_if_missing "llama3"
pull_if_missing "llava"
pull_if_missing "qwen3"

# Build comp4431-tutor custom model from Modelfile if not present
if ! curl -sf "$OLLAMA_URL/api/tags" | python -c "import sys,json; tags=json.load(sys.stdin); models=[m['name'].split(':')[0] for m in tags.get('models',[])]; sys.exit(0 if 'comp4431-tutor' in models else 1)"; then
    echo "==> Creating comp4431-tutor from Modelfile ..."
    # Read the Modelfile and send as create request
    MODELFILE_CONTENT=$(cat /app/Modelfile)
    curl -sf "$OLLAMA_URL/api/create" -d "$(python -c "import json; print(json.dumps({'name': 'comp4431-tutor', 'modelfile': open('/app/Modelfile').read()}))")" | while read -r line; do
        status=$(echo "$line" | python -c "import sys,json; print(json.load(sys.stdin).get('status',''))" 2>/dev/null || true)
        [ -n "$status" ] && echo "    comp4431-tutor: $status"
    done
    echo "==> comp4431-tutor created."
else
    echo "==> comp4431-tutor already available."
fi

echo "==> Starting AI Tutor ..."
if [ "${PUBLIC_MODE}" = "1" ]; then
    echo "==> Public mode enabled — launching with Cloudflare tunnel"
    exec python app.py --public
else
    exec python app.py
fi
