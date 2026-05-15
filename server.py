#!/usr/bin/env python3
"""Server for Gemini Live API with Ephemeral Tokens.

Provides POST /api/token, optional Mem0 hosted memory (POST /api/memory/search,
POST /api/memory/add via MemoryClient), and when enabled serves the built React
app from frontend/dist (run ``npm run build`` in frontend/ first).
"""

import asyncio
import datetime
import json
import mimetypes
import os
from typing import Optional

from aiohttp import web
from dotenv import load_dotenv
from google import genai

import mem0_cloud_service

# Load environment variables from .env file.
# PowerShell redirection can create UTF-16 files, so fall back if needed.
try:
    load_dotenv(encoding="utf-8")
except UnicodeDecodeError:
    load_dotenv(encoding="utf-16")

# Configuration (HTTP_PORT or PORT — avoids WinError 10048 if 8000 is already taken)
def _http_port() -> int:
    raw = os.environ.get("HTTP_PORT") or os.environ.get("PORT") or "8000"
    try:
        p = int(raw)
    except ValueError:
        raise SystemExit(f"Invalid HTTP_PORT/PORT: {raw!r}") from None
    if not (1 <= p <= 65535):
        raise SystemExit(f"HTTP_PORT/PORT out of range: {p}")
    return p


HTTP_PORT = _http_port()
API_KEY = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")

FRONTEND_DIST = os.path.join(os.path.dirname(__file__), "frontend", "dist")

# If a built asset is missing, return 404; otherwise fall back to index.html (SPA).
_STATIC_EXT_NO_SPA_FALLBACK = frozenset(
    {
        ".js",
        ".mjs",
        ".css",
        ".map",
        ".json",
        ".woff",
        ".woff2",
        ".ttf",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".svg",
        ".ico",
        ".wasm",
        ".webmanifest",
    }
)


def _env_bool(key: str, default: bool) -> bool:
    raw = os.environ.get(key)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


# Always allowed (unioned with CORS_ORIGINS). Browser Origin has no trailing slash.
_DEFAULT_CORS_ORIGINS: frozenset[str] = frozenset(
    {
        "http://local-dev.pearson.com:4000",
    }
)


def _cors_origins() -> frozenset[str]:
    raw = os.environ.get("CORS_ORIGINS", "").strip()
    env_origins = frozenset(part.strip().rstrip("/") for part in raw.split(",") if part.strip())
    return _DEFAULT_CORS_ORIGINS | env_origins


SERVE_FRONTEND = _env_bool("SERVE_FRONTEND", True)
CORS_ORIGINS = _cors_origins()


def _cors_api_headers(origin: str) -> dict:
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Mem0-Api-Secret",
        "Access-Control-Max-Age": "86400",
    }


@web.middleware
async def cors_middleware(request: web.Request, handler):
    if not CORS_ORIGINS:
        return await handler(request)

    origin = request.headers.get("Origin")
    if request.method == "OPTIONS" and request.path.startswith("/api/"):
        if origin and origin in CORS_ORIGINS:
            return web.Response(status=204, headers=_cors_api_headers(origin))
        return web.Response(status=403, text="CORS origin not allowed")

    resp = await handler(request)
    if origin and origin in CORS_ORIGINS and request.path.startswith("/api/"):
        for key, val in _cors_api_headers(origin).items():
            if key != "Access-Control-Max-Age":
                resp.headers[key] = val
    return resp


async def api_root(request):
    return web.json_response({"service": "token-api"})

# Initialize the Gemini GenAI client (required for /api/token)
if not API_KEY:
    print(
        "Warning: No API key found. Set GEMINI_API_KEY or GOOGLE_API_KEY in .env "
        "or your environment. The web UI will load, but POST /api/token will fail."
    )
    client = None
else:
    client = genai.Client(api_key=API_KEY, http_options={"api_version": "v1alpha"})


async def get_ephemeral_token(request):
    """Generates an ephemeral token for the Gemini Live API."""
    if client is None:
        return web.json_response(
            {
                "error": "API key not configured. Set GEMINI_API_KEY or GOOGLE_API_KEY.",
            },
            status=503,
        )
    try:
        # Optional: Allow client to pass an API key
        # data = await request.json()
        # api_key = data.get("api_key")
        # if api_key:
        #     local_client = genai.Client(api_key=api_key, http_options={'api_version': 'v1alpha'})
        # else:
        #     local_client = client

        now = datetime.datetime.now(tz=datetime.timezone.utc)
        expire_time = now + datetime.timedelta(minutes=30)
        
        # Create an ephemeral token
        token = client.auth_tokens.create(
            config={
                "uses": 1,
                "expire_time": expire_time.isoformat(),
                "new_session_expire_time": (now + datetime.timedelta(minutes=1)).isoformat(),
                "http_options": {"api_version": "v1alpha"},
            }
        )

        return web.json_response({
            "token": token.name,
            "expires_at": expire_time.isoformat()
        })
    except Exception as e:
        print(f"Error generating ephemeral token: {e}")
        return web.json_response({"error": str(e)}, status=500)


def _mem0_route_secret_ok(request: web.Request) -> bool:
    secret = (os.environ.get("MEM0_API_SECRET") or "").strip()
    if not secret:
        return True
    return request.headers.get("X-Mem0-Api-Secret", "") == secret


def _mem0_unavailable_response():
    if not mem0_cloud_service.mem0_api_key():
        return web.json_response(
            {
                "error": "Mem0 not configured. Set MEM0_API_KEY (Mem0 dashboard).",
            },
            status=503,
        )
    return web.json_response(
        {
            "error": "Mem0 client unavailable.",
            "detail": mem0_cloud_service.init_error_message() or "Unknown error.",
        },
        status=503,
    )


async def api_memory_search(request: web.Request):
    if not _mem0_route_secret_ok(request):
        return web.json_response({"error": "Forbidden"}, status=403)
    if mem0_cloud_service.get_memory_client() is None:
        return _mem0_unavailable_response()
    try:
        payload = await request.json()
    except (json.JSONDecodeError, TypeError, ValueError):
        return web.json_response({"error": "Invalid JSON body"}, status=400)
    query = payload.get("query")
    if not query or not isinstance(query, str):
        return web.json_response({"error": "Missing or invalid 'query'"}, status=400)
    user_id = payload.get("user_id") or os.environ.get(
        "MEM0_DEFAULT_USER_ID", "anonymous"
    )
    try:
        data = await asyncio.to_thread(
            mem0_cloud_service.search_memories, query.strip(), str(user_id)
        )
        return web.json_response(data)
    except RuntimeError as e:
        return web.json_response({"error": str(e)}, status=503)
    except Exception as e:
        print(f"api_memory_search error: {e}")
        return web.json_response({"error": str(e)}, status=500)


async def api_memory_add(request: web.Request):
    if not _mem0_route_secret_ok(request):
        return web.json_response({"error": "Forbidden"}, status=403)
    if mem0_cloud_service.get_memory_client() is None:
        return _mem0_unavailable_response()
    try:
        payload = await request.json()
    except (json.JSONDecodeError, TypeError, ValueError):
        return web.json_response({"error": "Invalid JSON body"}, status=400)
    messages = payload.get("messages")
    if not isinstance(messages, list) or not messages:
        return web.json_response({"error": "Missing or invalid 'messages'"}, status=400)
    user_id = payload.get("user_id") or os.environ.get(
        "MEM0_DEFAULT_USER_ID", "anonymous"
    )
    metadata = payload.get("metadata")
    if metadata is not None and not isinstance(metadata, dict):
        return web.json_response({"error": "Invalid 'metadata'"}, status=400)
    try:
        data = await asyncio.to_thread(
            mem0_cloud_service.add_memories,
            messages,
            str(user_id),
            metadata if isinstance(metadata, dict) else None,
        )
        return web.json_response(data)
    except RuntimeError as e:
        return web.json_response({"error": str(e)}, status=503)
    except Exception as e:
        print(f"api_memory_add error: {e}")
        return web.json_response({"error": str(e)}, status=500)


def _safe_file_under(base_dir: str, relative_path: str) -> Optional[str]:
    """Return absolute file path if it exists under base_dir, else None."""
    base_abs = os.path.abspath(base_dir)
    candidate = os.path.abspath(os.path.join(base_abs, relative_path))
    if not (candidate == base_abs or candidate.startswith(base_abs + os.sep)):
        return None
    if os.path.isfile(candidate):
        return candidate
    return None


async def serve_static_file(request):
    """Serve built static files from frontend/dist (Vite output)."""
    raw = request.match_info.get("path", "")
    path = raw.lstrip("/") if isinstance(raw, str) else ""
    if ".." in path:
        return web.Response(text="Invalid path", status=400)

    if not path or path == "/":
        path = "index.html"

    base_dir = FRONTEND_DIST
    file_path = _safe_file_under(base_dir, path)

    if file_path is not None:
        content_type, _ = mimetypes.guess_type(file_path)
        if content_type is None:
            content_type = "application/octet-stream"
        try:
            with open(file_path, "rb") as f:
                content = f.read()
            return web.Response(body=content, content_type=content_type)
        except Exception as e:
            print(f"Error serving file {path}: {e}")
            return web.Response(text="Internal server error", status=500)

    _, ext = os.path.splitext(path)
    if ext.lower() in _STATIC_EXT_NO_SPA_FALLBACK:
        return web.Response(
            text="Not found. Build the UI: cd frontend && npm install && npm run build",
            status=404,
        )

    index_path = _safe_file_under(base_dir, "index.html")
    if index_path is None:
        return web.Response(
            text=(
                "Frontend not built. From the repo root run: "
                "cd frontend && npm install && npm run build"
            ),
            status=503,
        )
    try:
        with open(index_path, "rb") as f:
            content = f.read()
        return web.Response(body=content, content_type="text/html")
    except Exception as e:
        print(f"Error serving SPA index: {e}")
        return web.Response(text="Internal server error", status=500)


async def main():
    """Starts the HTTP server."""
    app = web.Application(middlewares=[cors_middleware])

    # API endpoints
    app.router.add_post("/api/token", get_ephemeral_token)
    app.router.add_post("/api/memory/search", api_memory_search)
    app.router.add_post("/api/memory/add", api_memory_add)

    if SERVE_FRONTEND:
        app.router.add_get("/", serve_static_file)
        app.router.add_get("/{path:.*}", serve_static_file)
    else:
        app.router.add_get("/", api_root)

    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "0.0.0.0", HTTP_PORT)
    await site.start()

    if SERVE_FRONTEND:
        ui_line = f"  Web Interface: http://localhost:{HTTP_PORT}  (from frontend/dist)"
        open_line = (
            f"  2. Build the UI once: cd frontend && npm install && npm run build\n"
            f"     Then open http://localhost:{HTTP_PORT} in your browser"
        )
    else:
        ui_line = "  Web Interface: (disabled — set SERVE_FRONTEND=true to serve frontend/dist)"
        open_line = (
            "  2. Run the Vite dev server in frontend/ (npm run dev) with proxy to this API, "
            "or set VITE_GEMINI_API_BASE to this server URL; use CORS_ORIGINS if needed"
        )
    cors_line = (
        f"  CORS_ORIGINS: {', '.join(sorted(CORS_ORIGINS))}"
        if CORS_ORIGINS
        else "  CORS_ORIGINS: (not set — cross-origin browser calls to /api/token will be blocked)"
    )

    print(f"""
================================================================
     Gemini Live API Server (Ephemeral Token Approach)
================================================================

{ui_line}
  API Endpoints: POST /api/token
                 POST /api/memory/search  (Mem0 MemoryClient; set MEM0_API_KEY)
                 POST /api/memory/add
  GET /          {"built React app (frontend/dist)" if SERVE_FRONTEND else 'JSON {"service":"token-api"}'}
{cors_line}

  Instructions:
  1. Set GEMINI_API_KEY or GOOGLE_API_KEY in .env or your environment
{open_line}
  3. Click Connect to start!

================================================================
""")
    
    # Keep the server running
    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped")
