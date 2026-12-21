import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  experimental_searchPickerOptions as searchPickerOptions,
  experimental_VoiceInputTextarea as VoiceInputTextarea,
} from "@get-bb/plugin-sdk/app";
import type { ExperimentalVoiceInputTextareaProps } from "@get-bb/plugin-sdk/app";
import type { PromptDraft, SkillOption } from "../../shared/model";
import {
  addSkillMention,
  findSkillQuery,
  type SkillQuery,
} from "../../shared/prompt";

export type SkillMentionTextareaProps = Omit<
  ExperimentalVoiceInputTextareaProps,
  "onValueChange" | "ref" | "value"
> & {
  skills: SkillOption[] | null;
  value: PromptDraft;
  onValueChange(value: PromptDraft): void;
};

export function SkillMentionTextarea({
  skills,
  value,
  onValueChange,
  onBlur,
  onFocus,
  onKeyDown,
  onSelect,
  ...textareaProps
}: SkillMentionTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const restoredCaretRef = useRef<number | null>(null);
  const [activeQuery, setActiveQuery] = useState<SkillQuery | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const listboxId = `${useId()}-skill-listbox`;

  const matchingSkills = useMemo(
    () =>
      activeQuery === null || skills === null
        ? []
        : searchPickerOptions({
            options: skills,
            query: activeQuery.query,
            getLabel: (skill) => skill.name,
            getAliases: (skill) => (skill.description === null ? [] : [skill.description]),
          }),
    [activeQuery, skills],
  );
  const selectedIndex = Math.min(highlightedIndex, Math.max(matchingSkills.length - 1, 0));
  const selectedSkill = matchingSkills[selectedIndex];

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;
    pendingCaretRef.current = null;
    const textarea = textareaRef.current;
    if (textarea === null) return;
    restoredCaretRef.current = caret;
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
  });

  const updateQuery = (text: string, selectionStart: number, selectionEnd: number) => {
    setActiveQuery(
      selectionStart === selectionEnd ? findSkillQuery(text, selectionStart) : null,
    );
    setHighlightedIndex(0);
  };

  const selectSkill = (skill: SkillOption) => {
    if (activeQuery === null) return;
    const next = addSkillMention(value, skill, activeQuery);
    const tokenEnd = activeQuery.start + skill.name.length + 1;
    pendingCaretRef.current = tokenEnd + (next.text[tokenEnd] === " " ? 1 : 0);
    onValueChange(next);
    setActiveQuery(null);
    setHighlightedIndex(0);
  };

  const optionId = (index: number) => `${listboxId}-option-${index}`;

  return (
    <div className="relative">
      <VoiceInputTextarea
        {...textareaProps}
        ref={textareaRef}
        value={value.text}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={activeQuery !== null}
        aria-controls={activeQuery === null ? undefined : listboxId}
        aria-activedescendant={
          activeQuery !== null && selectedSkill !== undefined ? optionId(selectedIndex) : undefined
        }
        onValueChange={(text) => {
          restoredCaretRef.current = null;
          const textarea = textareaRef.current;
          const selectionStart = textarea?.selectionStart ?? text.length;
          const selectionEnd = textarea?.selectionEnd ?? selectionStart;
          updateQuery(text, selectionStart, selectionEnd);
          onValueChange({ text, mentions: value.mentions });
        }}
        onFocus={(event) => {
          onFocus?.(event);
          if (restoredCaretRef.current === null) {
            updateQuery(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
              event.currentTarget.selectionEnd,
            );
          }
        }}
        onSelect={(event) => {
          onSelect?.(event);
          const { selectionStart, selectionEnd } = event.currentTarget;
          if (restoredCaretRef.current !== null) {
            const restoredCaret = restoredCaretRef.current;
            restoredCaretRef.current = null;
            if (selectionStart === restoredCaret && selectionEnd === restoredCaret) return;
          }
          updateQuery(event.currentTarget.value, selectionStart, selectionEnd);
        }}
        onBlur={(event) => {
          onBlur?.(event);
          restoredCaretRef.current = null;
          setActiveQuery(null);
          setHighlightedIndex(0);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented || activeQuery === null) return;
          if (event.key === "Escape") {
            event.preventDefault();
            setActiveQuery(null);
            return;
          }
          if (matchingSkills.length === 0) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setHighlightedIndex(
              event.key === "ArrowDown"
                ? (selectedIndex + 1) % matchingSkills.length
                : (selectedIndex - 1 + matchingSkills.length) % matchingSkills.length,
            );
            return;
          }
          if ((event.key === "Enter" || event.key === "Tab") && selectedSkill !== undefined) {
            event.preventDefault();
            selectSkill(selectedSkill);
          }
        }}
      />
      {activeQuery === null ? null : (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Skill suggestions"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {skills === null ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">Loading skills…</div>
          ) : skills.length === 0 ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">No skills available</div>
          ) : matchingSkills.length === 0 ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">No matching skills</div>
          ) : (
            matchingSkills.map((skill, index) => (
              <div
                key={`${skill.origin}:${skill.name}`}
                id={optionId(index)}
                role="option"
                aria-selected={index === selectedIndex}
                className={`cursor-pointer rounded px-2 py-1.5 ${
                  index === selectedIndex ? "bg-state-hover" : ""
                }`}
                onPointerEnter={() => setHighlightedIndex(index)}
                onPointerDown={(event) => {
                  event.preventDefault();
                  selectSkill(skill);
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">/{skill.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{skill.origin}</span>
                </div>
                {skill.description === null ? null : (
                  <div className="truncate text-xs text-muted-foreground">{skill.description}</div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
