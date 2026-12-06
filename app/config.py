import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

DATA_DIR = ROOT / "data"
POLICY_DIR = DATA_DIR / "policies_text"
DB_PATH = DATA_DIR / "store.db"
UPLOAD_DIR = DATA_DIR / "uploads"  # documents added from the UI (git-ignored)
STATIC_DIR = ROOT / "static"

CAIMEX_API_KEY = os.getenv("CAIMEX_API_KEY", "")
CAIMEX_BASE_URL = os.getenv("CAIMEX_BASE_URL", "https://api.caimex.ai/v1").rstrip("/")
CHAT_MODEL = os.getenv("CHAT_MODEL", "deepseek-v4-flash")
EMBED_MODEL = os.getenv("EMBED_MODEL", "bge-m3")
RERANK_MODEL = os.getenv("RERANK_MODEL", "bge-reranker-v2-m3")

# Models offered in the UI model picker
CHAT_MODELS = [
    "deepseek-v4-flash",
    "glm-5.3-flash",
    "mistral-small-latest",
    "mistral-large-2512",
    "qwen3.5-122b",
    "caimex/auto",
]

# USD per 1M tokens (input, output) from the CAIMEX /models list, for cost estimates
PRICING = {
    "deepseek-v4-flash": (0.38, 0.8),
    "glm-5.3-flash": (0.45, 0.8),
    "mistral-small-latest": (0.15, 0.6),
    "mistral-large-2512": (0.5, 1.5),
    "qwen3.5-122b": (1.0, 2.2),
    "bge-m3": (0.04, 0.05),
    "bge-reranker-v2-m3": (0.02, 0.04),
}

# "Today" for deciding which amendments are in force
AS_OF = os.getenv("AS_OF_DATE", "")

# Optional last-resort chat fallback to Google Gemini (OpenAI-compatible endpoint) when CAIMEX chat fails.
# OFF by default: the challenge rules say all AI must go through CAIMEX. Set GEMINI_FALLBACK=1 to enable.
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
GEMINI_BASE_URL = os.getenv("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai").rstrip("/")
GEMINI_FALLBACK = os.getenv("GEMINI_FALLBACK", "0").lower() in ("1", "true", "yes")
