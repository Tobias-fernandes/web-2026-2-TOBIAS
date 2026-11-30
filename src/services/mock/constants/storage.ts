/**
 * Artificial latency so the UI exercises its loading states. None on the
 * server, where the same repositories back the real API (server/handler.ts).
 */
export const MOCK_LATENCY_MS = typeof window === "undefined" ? 0 : 220;
