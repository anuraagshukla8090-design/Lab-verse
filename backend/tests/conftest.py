import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

# Tests never call the real Groq API: every LLM call is mocked.
os.environ["GROQ_API_KEY"] = "test-key"
os.environ.pop("GROQ_PROMPT_GUARD_MODEL", None)
os.environ["CHAT_RATE_LIMIT_PER_MIN"] = "1000"
os.environ["PLAN_RATE_LIMIT_PER_MIN"] = "1000"
