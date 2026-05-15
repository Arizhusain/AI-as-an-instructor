"""Mem0 hosted API via MemoryClient (https://docs.mem0.ai quickstart)."""

from __future__ import annotations

import os
from typing import Any, Optional

_client: Any = None
_init_error: Optional[str] = None


def mem0_api_key() -> str:
    return (os.environ.get("MEM0_API_KEY") or "").strip()


def get_memory_client() -> Any:
    """Lazy singleton MemoryClient; None if MEM0_API_KEY is unset or init fails."""
    global _client, _init_error
    key = mem0_api_key()
    if not key:
        return None
    if _client is not None:
        return _client
    try:
        from mem0 import MemoryClient

        _init_error = None
        _client = MemoryClient(api_key=key)
        return _client
    except Exception as e:
        _init_error = str(e)
        print(f"Mem0 MemoryClient init failed: {e}")
        return None


def init_error_message() -> Optional[str]:
    return _init_error


def search_memories(query: str, user_id: str) -> dict:
    """Hosted search: client.search(query, filters={"user_id": ...})."""
    client = get_memory_client()
    if client is None:
        raise RuntimeError(
            _init_error or "Set MEM0_API_KEY to your Mem0 API key (see Mem0 dashboard)."
        )
    return client.search(query, filters={"user_id": user_id})


def add_memories(
    messages: list,
    user_id: str,
    metadata: Optional[dict] = None,
) -> dict:
    """Hosted add: client.add(messages, user_id=...)."""
    client = get_memory_client()
    if client is None:
        raise RuntimeError(
            _init_error or "Set MEM0_API_KEY to your Mem0 API key (see Mem0 dashboard)."
        )
    kwargs: dict = {"user_id": user_id}
    if metadata:
        kwargs["metadata"] = metadata
    return client.add(messages, **kwargs)
