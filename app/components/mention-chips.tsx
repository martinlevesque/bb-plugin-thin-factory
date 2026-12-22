import { useMemo } from "react";
import type { PromptDraft } from "../../shared/model";
import {
  promptMentionDisplayText,
  promptMentionToken,
  reconcilePromptMentions,
  removePromptMention,
} from "../../shared/prompt";

interface MentionChipsProps {
  prompt: PromptDraft;
  onChange: (prompt: PromptDraft) => void;
}

export function MentionChips({ prompt, onChange }: MentionChipsProps) {
  const validMentions = useMemo(
    () => reconcilePromptMentions(prompt.text, prompt.mentions),
    [prompt],
  );
  if (validMentions.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1">
      {validMentions.map((mention) => {
        const token = promptMentionToken(mention.resource);
        const name =
          mention.resource.kind === "thread" ? mention.resource.label : mention.resource.name;
        const kind = mention.resource.kind === "thread" ? "thread" : "skill";
        return (
          <span
            key={`${mention.start}:${mention.end}:${token}`}
            className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs font-medium"
          >
            {promptMentionDisplayText(mention.resource)}
            <button
              type="button"
              aria-label={`Remove ${kind} ${name}`}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onChange(removePromptMention(prompt, mention))}
            >
              ×
            </button>
          </span>
        );
      })}
    </div>
  );
}
