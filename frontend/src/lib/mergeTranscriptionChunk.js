/**
 * Gemini Live transcription may be cumulative (full string each time) or
 * incremental deltas. Assigning only the latest chunk drops earlier content.
 *
 * @param {string} prev
 * @param {string} chunk
 * @returns {string}
 */
export function mergeTranscriptionChunk(prev, chunk) {
  const p = prev == null ? "" : String(prev);
  const c = chunk == null ? "" : String(chunk);
  if (!c) return p;
  if (!p) return c;
  if (c.startsWith(p)) return c;
  return p + c;
}
