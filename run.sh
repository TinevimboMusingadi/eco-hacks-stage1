#!/usr/bin/env bash
# One-command local run (macOS / Linux): venv + deps + .env + server + browser.
set -e
cd "$(dirname "$0")"
PY=${PYTHON:-python3}
[ -d .venv ] || $PY -m venv .venv
source .venv/bin/activate
pip install -q -r requirements.txt
if ! grep -qs '^CAIMEX_API_KEY=sk-' .env; then
  read -rsp "Paste your CAIMEX API key (sk-or-...): " KEY; echo
  echo "CAIMEX_API_KEY=$KEY" > .env
  echo "Saved to .env (git-ignored)."
fi
PORT=${PORT:-8000}
( sleep 3; (command -v open >/dev/null && open "http://localhost:$PORT") || (command -v xdg-open >/dev/null && xdg-open "http://localhost:$PORT") || true ) &
python -m uvicorn app.server:app --host 127.0.0.1 --port "$PORT"
