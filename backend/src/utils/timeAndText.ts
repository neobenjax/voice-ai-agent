/**
 * Shared timezone, watch-screen text formatting, TTS budgeting,
 * and cache-key normalization utilities.
 */

/**
 * Computes the exact ISO-8601 UTC offset (e.g., "-05:00", "+05:30", "+00:00")
 * for an IANA timezone at a specific Date, independent of the host OS timezone.
 * Works identically on Android Termux (local TZ) and Cloud Run (UTC containers).
 */
export function getTimeZoneOffsetIso(timeZone: string, date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
      hour: '2-digit',
    }).formatToParts(date);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    // Examples: "GMT-05:00", "GMT+05:30", "GMT"
    if (tzName === 'GMT' || tzName === 'UTC') {
      return '+00:00';
    }
    const match = /GMT([+-]\d{2}:\d{2})/.exec(tzName);
    if (match) {
      return match[1];
    }
  } catch {
    // Fall back to host timezone offset if an invalid IANA timezone was configured
  }

  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

/**
 * Normalizes an ISO datetime string to include the user's configured IANA timezone offset
 * if the model mistakenly appended "Z" (UTC) or omitted the offset.
 */
export function normalizeIsoWithTimezone(rawIso: string, timeZone: string): string {
  const trimmed = String(rawIso || '').trim();
  if (!trimmed) return trimmed;

  const parsed = new Date(trimmed);
  const referenceDate = !Number.isNaN(parsed.getTime()) ? parsed : new Date();
  const offset = getTimeZoneOffsetIso(timeZone, referenceDate);

  if (trimmed.endsWith('Z')) {
    return `${trimmed.slice(0, -1)}${offset}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(trimmed)) {
    return `${trimmed}${offset}`;
  }
  return trimmed;
}

/**
 * Formats a concise local time context block for the Gemini system instruction.
 */
export function formatLocalTimeContext(timeZone: string, now = new Date()): string {
  const offset = getTimeZoneOffsetIso(timeZone, now);
  let localStr: string;
  try {
    localStr = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(now);
  } catch {
    localStr = now.toISOString();
  }

  return `User local timezone: ${timeZone} (UTC offset ${offset})
Current local date/time: ${localStr} (${offset})
IMPORTANT: For calendar events, ALWAYS format startIso and endIso with offset "${offset}" (for example: 2026-12-22T17:00:00${offset}). NEVER use "Z" (UTC).`;
}

/**
 * Cleans markdown and trims text cleanly at sentence boundaries to fit a watch screen.
 */
export function formatWatchReply(rawText: string, maxChars: number): string {
  const cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, '').trim())
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned || maxChars <= 0 || cleaned.length <= maxChars) {
    return cleaned;
  }

  return trimAtBoundary(cleaned, maxChars);
}

/**
 * Prepares text for Gemini TTS within the configured character budget so spoken audio
 * stays concise (~10-15s) and under the watch's 96 KB inline BLE MP3 transfer cap.
 */
export function formatTtsText(rawText: string, maxChars: number): string {
  const stripped = String(rawText || '')
    .replace(/[*_`#]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripped || maxChars <= 0 || stripped.length <= maxChars) {
    return stripped;
  }

  return trimAtBoundary(stripped, maxChars);
}

function trimAtBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, Math.max(1, maxChars - 1));
  const lastSentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastSentence >= Math.floor(maxChars * 0.5)) {
    return slice.slice(0, lastSentence + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxChars * 0.6)) {
    return `${slice.slice(0, lastSpace).trim()}…`;
  }
  return `${slice.trim()}…`;
}

/**
 * Normalizes a natural-language user query into a stable cache key.
 */
export function normalizeCacheQuery(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[?!.,;:'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
