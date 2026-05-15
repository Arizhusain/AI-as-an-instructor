# Gemini Live API - React + Python

WebSocket client for Google's Gemini Live API with audio/video streaming support using **Ephemeral Tokens**. The UI is **React (Vite)**; the token API is **Python (aiohttp)**.

## Quick Start (single origin)

```bash
# 1. Python env
uv venv
.venv\Scripts\activate   # Windows — on macOS/Linux: source .venv/bin/activate
uv pip install -r requirements.txt

# 2. API key
echo GEMINI_API_KEY=your_actual_api_key_here > .env

# 3. Build the frontend (required before server can serve the UI)
cd frontend
npm install
npm run build
cd ..

# 4. Start server (serves POST /api/token and static files from frontend/dist)
uv run server.py

# 5. Open http://localhost:8000 (or your HTTP_PORT)
```

## Local development (Vite + API, two terminals)

**Terminal A — Python API** (optional: disable serving `dist` if you only use Vite)

```powershell
$env:SERVE_FRONTEND="false"
$env:CORS_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
$env:HTTP_PORT="8000"
uv run server.py
```

**Terminal B — Vite dev server**

```bash
cd frontend
npm install
npm run dev
```

Vite proxies `POST /api/token` to `http://127.0.0.1:8000` by default. To point at another API host/port, set **`VITE_DEV_API_PROXY`** (see [`frontend/vite.config.js`](frontend/vite.config.js)).

Open **http://localhost:5173**. The app calls `/api/token` on the Vite origin; the proxy forwards to Python.

## Split frontend and backend (production-style)

Run the API on one host and the built static files on another (for example a CDN or static host). Set **`VITE_GEMINI_API_BASE`** at **build time** to the API origin (no trailing slash), then rebuild:

```bash
cd frontend
set VITE_GEMINI_API_BASE=http://localhost:8000   # Windows cmd — use $env:... in PowerShell
npm run build
```

On the Python side, set **`CORS_ORIGINS`** to the UI origin(s) so the browser can call `POST /api/token`.

| Variable | Default | Purpose |
|----------|---------|---------|
| `SERVE_FRONTEND` | `true` | When `false`, only the API is served; `GET /` returns `{"service":"token-api"}`. |
| `CORS_ORIGINS` | (empty) | Extra allowed `Origin` values (comma-separated), **merged** with built-in defaults in `server.py` (includes `http://local-dev.pearson.com:4000`). Trailing slashes in env values are ignored. |
| `VITE_GEMINI_API_BASE` | (empty) | Build-time: API origin for token fetch (`/api/token` appended). Empty = same origin. |
| `VITE_DEV_API_PROXY` | `http://127.0.0.1:8000` | Dev-only: Vite proxy target for `/api/token`. |

## Features

- **Direct client-to-server connection**: WebSocket from the browser to the Gemini Live API.
- **Ephemeral tokens**: Short-lived tokens from the backend.
- **Real-time audio/video**: Web Audio worklets and getUserMedia / getDisplayMedia.
- **Custom tools**: Browser alerts and CSS injection examples.
- **Device selection**: Microphone and camera lists.

## Project structure

```
/
├── server.py              # Token API + static server (frontend/dist)
├── requirements.txt
├── .env
└── frontend/
    ├── package.json
    ├── vite.config.js
    ├── index.html          # Vite shell
    ├── public/audio-processors/   # Audio worklets (copied to dist root)
    └── src/
        ├── main.jsx
        ├── App.jsx         # UI and session logic
        ├── App.css
        └── lib/
            ├── geminilive.js   # GeminiLiveAPI client
            ├── mediaUtils.js   # Audio/video helpers
            └── tools.js        # Tool definitions
```

## Core APIs (same as before, now ES modules under `src/lib`)

```javascript
import { GeminiLiveAPI } from "./lib/geminilive.js";
import { AudioStreamer, VideoStreamer, AudioPlayer } from "./lib/mediaUtils.js";

const client = new GeminiLiveAPI(token, model);
client.addFunction(toolInstance);
client.connect();
client.sendTextMessage("Hello");
```

## Security & architecture

1. **Backend**: Uses `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) to create an ephemeral token via `google-genai`.
2. **Frontend**: `POST /api/token` returns `{ token, expires_at }`.
3. **Browser**: Opens a WebSocket to `generativelanguage.googleapis.com` with that token.

Python 3.14.4