/** Base URL for the aiohttp server (same origin or VITE_GEMINI_API_BASE). */

export function geminiApiBase() {
  return (import.meta.env.VITE_GEMINI_API_BASE || "").trim().replace(/\/$/, "");
}

export function apiUrl(path) {
  const p = path.startsWith("/") ? path : `/${path}`;
  const base = geminiApiBase();
  return base ? `${base}${p}` : p;
}

export function tokenApiUrl() {
  return apiUrl("/api/token");
}
