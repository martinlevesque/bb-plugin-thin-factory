import type { PromptDraft } from "../../../../shared/model";
import { reconcilePromptMentions } from "../../../../shared/prompt";

export function readStoredPrompt(storageKey: string): PromptDraft {
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (stored === null) return { text: "", mentions: [] };
    const parsed = JSON.parse(stored) as Partial<PromptDraft> | null;
    if (typeof parsed?.text !== "string" || !Array.isArray(parsed.mentions)) {
      return { text: "", mentions: [] };
    }
    return {
      text: parsed.text,
      mentions: reconcilePromptMentions(parsed.text, parsed.mentions),
    };
  } catch {
    return { text: "", mentions: [] };
  }
}

export function writeStoredPrompt(storageKey: string, prompt: PromptDraft): void {
  try {
    if (prompt.text === "" && prompt.mentions.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(prompt));
    }
  } catch {
    // Embedded or privacy-restricted contexts can make local storage unavailable.
  }
}
