import concurrent.futures
import json
import requests
from tenacity import retry, stop_after_attempt, wait_exponential, retry_if_exception_type

from config import OLLAMA_BASE_URL, LLM_MODEL, LLM_MODEL_BASE, VISION_MODEL


def _check_model_exists(model_name):
    """Check if a model exists in Ollama. Return model_name, fallback, or first available."""
    try:
        resp = requests.get(f"{OLLAMA_BASE_URL}/api/tags", timeout=5)
        if resp.ok:
            available = [m["name"] for m in resp.json().get("models", [])]
            short_names = [m.split(":")[0] for m in available]
            # 1. Try the requested model
            if model_name in available or (":" not in model_name and model_name in short_names):
                return model_name
            # 2. Try the configured fallback
            if LLM_MODEL_BASE in available or (":" not in LLM_MODEL_BASE and LLM_MODEL_BASE in short_names):
                print(f"[LLM] Model '{model_name}' not found, falling back to '{LLM_MODEL_BASE}'")
                return LLM_MODEL_BASE
            # 3. Use first available model
            if available:
                first = available[0]
                print(f"[LLM] Neither '{model_name}' nor '{LLM_MODEL_BASE}' found, using '{first}'")
                return first
            print(f"[LLM] No models installed in Ollama")
    except Exception as e:
        print(f"[LLM] Could not check Ollama models: {e}")
    print(f"[LLM] Model '{model_name}' not found, falling back to '{LLM_MODEL_BASE}'")
    return LLM_MODEL_BASE


def list_models():
    """List all available Ollama models."""
    try:
        resp = requests.get(f"{OLLAMA_BASE_URL}/api/tags", timeout=5)
        if resp.ok:
            return [m["name"] for m in resp.json().get("models", [])]
    except Exception as e:
        print(f"[LLM] Could not list models: {e}")
    return []


def _resolve_model(model=None):
    """Return the model to use: explicit choice, or the startup default."""
    if model:
        return model
    return _active_model


# Determine the actual model to use at startup
_active_model = _check_model_exists(LLM_MODEL)
print(f"[LLM] Using model: {_active_model}")


def _handle_retry_error(retry_state):
    """Log retry attempts for debugging."""
    print(f"Retrying LLM call... Attempt #{retry_state.attempt_number}")


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=2, max=30),
    retry=retry_if_exception_type((requests.RequestException, ConnectionError)),
    before_sleep=_handle_retry_error,
)
def chat(system_prompt, user_message, history=None, model=None):
    """Send a chat completion request to Ollama."""
    messages = [{"role": "system", "content": system_prompt}]

    if history:
        for msg in history:
            role = "assistant" if msg["role"] in ("assistant", "model") else msg["role"]
            messages.append({"role": role, "content": msg["content"]})

    messages.append({"role": "user", "content": user_message})

    response = requests.post(
        f"{OLLAMA_BASE_URL}/api/chat",
        json={
            "model": _resolve_model(model),
            "messages": messages,
            "stream": False,
            "options": {
                "temperature": 0.7,
                "num_predict": 2048,
            },
        },
        timeout=300,  # CPU inference can be slow
    )
    response.raise_for_status()
    return response.json()["message"]["content"]


def _connect_stream(messages, model=None):
    """Establish the streaming connection to Ollama (retried on failure)."""
    response = requests.post(
        f"{OLLAMA_BASE_URL}/api/chat",
        json={
            "model": _resolve_model(model),
            "messages": messages,
            "stream": True,
            "options": {
                "temperature": 0.7,
                "num_predict": 2048,
            },
        },
        timeout=600,
        stream=True,
    )
    response.raise_for_status()
    return response


def chat_stream(system_prompt, user_message, history=None, model=None):
    """Send a streaming chat request to Ollama. Yields content tokens as they arrive."""
    messages = [{"role": "system", "content": system_prompt}]

    if history:
        for msg in history:
            role = "assistant" if msg["role"] in ("assistant", "model") else msg["role"]
            messages.append({"role": role, "content": msg["content"]})

    messages.append({"role": "user", "content": user_message})

    # Retry the initial connection up to 3 times
    last_err = None
    for attempt in range(3):
        try:
            response = _connect_stream(messages, model=model)
            break
        except (requests.RequestException, ConnectionError) as e:
            last_err = e
            print(f"[LLM] Stream connection attempt #{attempt + 1} failed: {e}")
    else:
        raise last_err

    for line in response.iter_lines():
        if line:
            data = json.loads(line)
            token = data.get("message", {}).get("content", "")
            if token:
                yield token
            if data.get("done"):
                break


def chat_parallel(prompt_pairs, timeout=600, model=None):
    """For Mode D — make parallel calls with different system prompts.

    Args:
        prompt_pairs: list of (system_prompt, user_message) tuples
        timeout: max seconds to wait for all results (default 10 min)
        model: optional model override
    Returns:
        list of response strings
    """
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = [executor.submit(chat, sys, msg, model=model) for sys, msg in prompt_pairs]
        return [f.result(timeout=timeout) for f in futures]


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=2, max=30),
    retry=retry_if_exception_type((requests.RequestException, ConnectionError)),
)
def vision_ocr(image_base64, mime_type="image/jpeg"):
    """For Mode E — OCR using llava vision model via Ollama."""
    messages = [
        {
            "role": "user",
            "content": (
                "Transcribe ALL text visible in this image exactly as written. "
                "Include mathematical notation, diagram labels, and any handwritten content. "
                "Preserve the structure and formatting."
            ),
            "images": [image_base64],
        }
    ]

    response = requests.post(
        f"{OLLAMA_BASE_URL}/api/chat",
        json={
            "model": VISION_MODEL,
            "messages": messages,
            "stream": False,
        },
        timeout=180,
    )
    response.raise_for_status()
    return response.json()["message"]["content"]
