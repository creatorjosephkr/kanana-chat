#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/backend"
uv sync --python 3.12
echo "🐻 나나곰 서버를 시작합니다: http://127.0.0.1:8765"
exec uv run python server.py
