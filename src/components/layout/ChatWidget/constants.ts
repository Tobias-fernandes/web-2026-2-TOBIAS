import type { ChatMessage } from "./types";

/** Shown before the first question, so the panel never opens on a blank box. */
export const CHAT_GREETING: ChatMessage = {
  id: "greeting",
  role: "model",
  text:
    "Olá! Sou o assistente do AltoTech Manager. Lembro das nossas conversas anteriores e sei a hora certa do Brasil. Como posso ajudar?",
};

/**
 * Gives up on a reply that never ends. A Lambda that crashes mid-answer sends
 * nothing more, and without this the input would stay locked forever.
 */
export const CHAT_REPLY_TIMEOUT_MS = 60_000;

export const CHAT_MAX_LENGTH = 2000;
