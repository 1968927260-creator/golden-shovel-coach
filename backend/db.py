"""SQLite 访问层：连接、建表、通用读写封装。"""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("JCC_DATA_DIR", BASE_DIR / "data"))
DB_PATH = Path(os.environ.get("JCC_DB_PATH", DATA_DIR / "jcc.db"))
SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"


def ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def connect() -> sqlite3.Connection:
    ensure_data_dir()
    conn = sqlite3.connect(DB_PATH, timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=20000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def session():
    conn = connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with session() as conn:
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))


def rows_to_dicts(rows) -> list[dict]:
    return [dict(r) for r in rows]


def load_json(text, default=None):
    if not text:
        return default
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return default


def dump_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)
