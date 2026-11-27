"""
Thread-safe CSV audit logger for every outbound LLM API call.

Writes strictly to a confined project-root path `<PROJECT_ROOT>/logs/llm_api_calls.csv`
with exact columns: date, time, api_type, model, input, output.
"""

from __future__ import annotations

import csv
import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOGS_DIR = (PROJECT_ROOT / "logs").resolve()
LOG_CSV_PATH = (LOGS_DIR / "llm_api_calls.csv").resolve()
CSV_HEADERS = ["date", "time", "api_type", "model", "input", "output"]

_LOCK = threading.Lock()
_MAX_CELL_CHARS = 8000


def _ensure_confined_log_path() -> Path:
    if not str(LOG_CSV_PATH).startswith(str(LOGS_DIR) + "/"):
        raise ValueError("Resolved LLM log path escapes confined logs directory.")
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    if not LOG_CSV_PATH.exists() or LOG_CSV_PATH.stat().st_size == 0:
        with LOG_CSV_PATH.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(CSV_HEADERS)
    return LOG_CSV_PATH


def _sanitize_csv_cell(value: str) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(text) > _MAX_CELL_CHARS:
        text = text[:_MAX_CELL_CHARS] + "...[truncated]"
    # Guard against spreadsheet formula injection (=, +, -, @ at start of cell)
    if text and text[0] in ("=", "+", "-", "@"):
        text = "'" + text
    return text


def extract_text_from_content(content: Any) -> str:
    """
    Extracts clean human-readable text from LangChain message content.
    Handles both plain strings and OpenAI Responses API / reasoning content block lists
    (skipping opaque encrypted_content reasoning blobs).
    """
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str) and item.strip():
                parts.append(item.strip())
            elif isinstance(item, dict):
                block_type = str(item.get("type") or "").lower()
                if block_type == "reasoning":
                    continue
                txt = item.get("text")
                if isinstance(txt, str) and txt.strip():
                    parts.append(txt.strip())
                elif isinstance(txt, dict) and isinstance(txt.get("value"), str) and txt["value"].strip():
                    parts.append(txt["value"].strip())
        return "\n".join(parts).strip()
    return str(content).strip()


def serialize_messages_for_log(messages: list[Any]) -> str:
    serialized: list[dict[str, Any]] = []
    for m in messages:
        if isinstance(m, dict):
            serialized.append({
                "role": str(m.get("role", "unknown")),
                "content": extract_text_from_content(m.get("content"))[:1500],
            })
        else:
            role = getattr(m, "type", m.__class__.__name__)
            content = extract_text_from_content(getattr(m, "content", ""))
            entry: dict[str, Any] = {"role": str(role), "content": content[:1500]}
            tool_calls = getattr(m, "tool_calls", None)
            if tool_calls:
                entry["tool_calls"] = [
                    {"name": tc.get("name"), "args": tc.get("args")}
                    for tc in tool_calls
                ]
            serialized.append(entry)
    return json.dumps(serialized, ensure_ascii=False)


def serialize_ai_output_for_log(ai_msg: Any) -> str:
    content = extract_text_from_content(getattr(ai_msg, "content", ""))
    tool_calls = getattr(ai_msg, "tool_calls", None) or []
    if tool_calls:
        payload = {
            "content": content,
            "tool_calls": [
                {"name": tc.get("name"), "args": tc.get("args")}
                for tc in tool_calls
            ],
        }
        return json.dumps(payload, ensure_ascii=False)
    return content


def log_llm_api_call(
    api_type: str,
    model: str,
    input_payload: str,
    output_payload: str,
) -> None:
    """Appends one audited LLM API call row to logs/llm_api_calls.csv."""
    now = datetime.now(timezone.utc)
    date_str = now.strftime("%Y-%m-%d")
    time_str = now.strftime("%H:%M:%S UTC")

    row = [
        date_str,
        time_str,
        _sanitize_csv_cell(api_type),
        _sanitize_csv_cell(model),
        _sanitize_csv_cell(input_payload),
        _sanitize_csv_cell(output_payload),
    ]

    with _LOCK:
        path = _ensure_confined_log_path()
        with path.open("a", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(row)


def read_llm_log_csv() -> tuple[Path, int]:
    """Ensures CSV exists and returns (path, row_count excluding header)."""
    with _LOCK:
        path = _ensure_confined_log_path()
        row_count = 0
        with path.open("r", encoding="utf-8", newline="") as f:
            reader = csv.reader(f)
            next(reader, None)  # skip header
            for _ in reader:
                row_count += 1
        return path, row_count
