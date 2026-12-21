import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_searchPickerOptions as searchPickerOptions,
  experimental_VoiceInputTextarea as VoiceInputTextarea,
} from "@get-bb/plugin-sdk/app";
import type { ExperimentalVoiceInputTextareaProps } from "@get-bb/plugin-sdk/app";
import type { PromptDraft, PromptMention, SkillOption, ThreadOption } from "../../shared/model";
import {
  addSkillMention,
  addThreadMention,
  findSkillQuery,
  findThreadQuery,
  promptMentionDisplayText,
  reconcilePromptMentions,
  type MentionQuery,
} from "../../shared/prompt";

export type PromptMentionTextareaProps = Omit<
  ExperimentalVoiceInputTextareaProps,
  "onValueChange" | "ref" | "value"
> & {
  skills: SkillOption[] | null;
  threads?: ThreadOption[] | null;
  value: PromptDraft;
  onValueChange(value: PromptDraft): void;
};

export type SkillMentionTextareaProps = Omit<PromptMentionTextareaProps, "threads">;

type ActiveQuery = {
  kind: "skill" | "thread";
  range: MentionQuery;
};

type MentionOption =
  | { kind: "skill"; skill: SkillOption }
  | { kind: "thread"; thread: ThreadOption };

const OVERLAY_STYLE_PROPERTIES = [
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-radius",
  "box-sizing",
  "direction",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "line-height",
  "opacity",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "tab-size",
  "text-align",
  "text-indent",
  "text-transform",
] as const;

function InlineMentionDisplay({
  text,
  mentions,
}: {
  text: string;
  mentions: readonly PromptMention[];
}) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const mention of mentions) {
    parts.push(text.slice(cursor, mention.start));
    const token = text.slice(mention.start, mention.end);
    if (mention.resource.kind === "thread") {
      parts.push(
        <span
          key={`${mention.start}:${mention.end}:${mention.resource.threadId}`}
          className="relative inline-block"
        >
          <span className="invisible">{token}</span>
          <span
            data-inline-thread-mention={mention.resource.threadId}
            title={mention.resource.label}
            className="absolute inset-x-0 top-0 box-border overflow-hidden text-ellipsis whitespace-nowrap rounded-sm bg-state-hover px-0.5"
          >
            {promptMentionDisplayText(mention.resource)}
          </span>
        </span>,
      );
    } else {
      parts.push(token);
    }
    cursor = mention.end;
  }
  parts.push(text.slice(cursor));
  return (
    <>
      {parts}
      {"\u200b"}
    </>
  );
}

export function PromptMentionTextarea({
  skills,
  threads,
  value,
  onValueChange,
  onBlur,
  onFocus,
  onKeyDown,
  onScroll,
  onSelect,
  ...textareaProps
}: PromptMentionTextareaProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const restoredCaretRef = useRef<number | null>(null);
  const [activeQuery, setActiveQuery] = useState<ActiveQuery | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const listboxId = `${useId()}-mention-listbox`;
  const inlineMentions = useMemo(
    () => reconcilePromptMentions(value.text, value.mentions),
    [value],
  );
  const hasThreadMentions = inlineMentions.some((mention) => mention.resource.kind === "thread");

  const matchingSkills = useMemo(
    () =>
      activeQuery?.kind !== "skill" || skills === null
        ? []
        : searchPickerOptions({
            options: skills,
            query: activeQuery.range.query,
            getLabel: (skill) => skill.name,
            getAliases: (skill) => (skill.description === null ? [] : [skill.description]),
          }),
    [activeQuery, skills],
  );
  const matchingThreads = useMemo(
    () =>
      activeQuery?.kind !== "thread" || threads == null
        ? []
        : searchPickerOptions({
            options: threads,
            query: activeQuery.range.query,
            getLabel: (thread) => thread.label,
            getAliases: (thread) => [thread.id, `thread:${thread.id}`, thread.projectId],
          }),
    [activeQuery, threads],
  );
  const options: MentionOption[] =
    activeQuery?.kind === "thread"
      ? matchingThreads.map((thread) => ({ kind: "thread", thread }))
      : matchingSkills.map((skill) => ({ kind: "skill", skill }));
  const selectedIndex = Math.min(highlightedIndex, Math.max(options.length - 1, 0));
  const selectedOption = options[selectedIndex];

  const syncOverlay = useCallback(() => {
    const container = containerRef.current;
    const textarea = textareaRef.current;
    const overlay = overlayRef.current;
    if (container === null || textarea === null || overlay === null) return;
    const containerRect = container.getBoundingClientRect();
    const textareaRect = textarea.getBoundingClientRect();
    overlay.style.top = `${textareaRect.top - containerRect.top}px`;
    overlay.style.left = `${textareaRect.left - containerRect.left}px`;
    overlay.style.width = `${textareaRect.width}px`;
    overlay.style.height = `${textareaRect.height}px`;
    const computed = window.getComputedStyle(textarea);
    for (const property of OVERLAY_STYLE_PROPERTIES) {
      overlay.style.setProperty(property, computed.getPropertyValue(property));
    }
    overlay.style.borderStyle = "solid";
    overlay.style.borderColor = "transparent";
    overlay.scrollTop = textarea.scrollTop;
    overlay.scrollLeft = textarea.scrollLeft;
  }, []);

  useLayoutEffect(() => {
    syncOverlay();
  });

  useEffect(() => {
    const container = containerRef.current;
    const textarea = textareaRef.current;
    if (textarea === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncOverlay());
    observer.observe(textarea);
    if (container !== null) observer.observe(container);
    return () => observer.disconnect();
  }, [syncOverlay]);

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
    if (selectionStart !== selectionEnd) {
      setActiveQuery(null);
    } else {
      const skillQuery = findSkillQuery(text, selectionStart);
      if (skillQuery !== null) {
        setActiveQuery({ kind: "skill", range: skillQuery });
      } else {
        const threadQuery = threads === undefined ? null : findThreadQuery(text, selectionStart);
        setActiveQuery(threadQuery === null ? null : { kind: "thread", range: threadQuery });
      }
    }
    setHighlightedIndex(0);
  };

  const selectOption = (option: MentionOption) => {
    if (activeQuery === null) return;
    const next =
      option.kind === "skill"
        ? addSkillMention(value, option.skill, activeQuery.range)
        : addThreadMention(value, option.thread, activeQuery.range);
    const token =
      option.kind === "skill" ? `/${option.skill.name}` : `@thread:${option.thread.id}`;
    const tokenEnd = activeQuery.range.start + token.length;
    pendingCaretRef.current = tokenEnd + (next.text[tokenEnd] === " " ? 1 : 0);
    onValueChange(next);
    setActiveQuery(null);
    setHighlightedIndex(0);
  };

  const optionId = (index: number) => `${listboxId}-option-${index}`;
  const loading = activeQuery?.kind === "thread" ? threads == null : skills === null;
  const empty =
    activeQuery?.kind === "thread"
      ? threads?.length === 0
      : skills !== null && skills.length === 0;
  const noMatchesLabel =
    activeQuery?.kind === "thread" ? "No matching threads" : "No matching skills";
  const noOptionsLabel =
    activeQuery?.kind === "thread" ? "No threads available" : "No skills available";
  const loadingLabel =
    activeQuery?.kind === "thread" ? "Loading threads…" : "Loading skills…";

  return (
    <div ref={containerRef} className="relative">
      {hasThreadMentions ? (
        <div
          ref={overlayRef}
          aria-hidden="true"
          data-mention-overlay="true"
          className="pointer-events-none absolute z-0 overflow-hidden whitespace-pre-wrap break-words text-foreground"
        >
          <InlineMentionDisplay text={value.text} mentions={inlineMentions} />
        </div>
      ) : null}
      <VoiceInputTextarea
        {...textareaProps}
        ref={textareaRef}
        value={value.text}
        style={{
          ...textareaProps.style,
          position: hasThreadMentions ? "relative" : textareaProps.style?.position,
          zIndex: hasThreadMentions ? 1 : textareaProps.style?.zIndex,
          color: hasThreadMentions ? "transparent" : textareaProps.style?.color,
          backgroundColor: hasThreadMentions
            ? "transparent"
            : textareaProps.style?.backgroundColor,
          caretColor: hasThreadMentions ? "CanvasText" : textareaProps.style?.caretColor,
        }}
        role={textareaProps.role ?? "combobox"}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={activeQuery !== null}
        aria-controls={activeQuery === null ? undefined : listboxId}
        aria-activedescendant={
          activeQuery !== null && selectedOption !== undefined ? optionId(selectedIndex) : undefined
        }
        onValueChange={(text) => {
          restoredCaretRef.current = null;
          const textarea = textareaRef.current;
          const selectionStart = textarea?.selectionStart ?? text.length;
          const selectionEnd = textarea?.selectionEnd ?? selectionStart;
          updateQuery(text, selectionStart, selectionEnd);
          onValueChange({ text, mentions: reconcilePromptMentions(text, value.mentions) });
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
        onScroll={(event) => {
          onScroll?.(event);
          const overlay = overlayRef.current;
          if (overlay === null) return;
          overlay.scrollTop = event.currentTarget.scrollTop;
          overlay.scrollLeft = event.currentTarget.scrollLeft;
        }}
        onBlur={(event) => {
          onBlur?.(event);
          restoredCaretRef.current = null;
          setActiveQuery(null);
          setHighlightedIndex(0);
        }}
        onKeyDown={(event) => {
          if (!event.defaultPrevented && activeQuery !== null) {
            if (event.key === "Escape") {
              event.preventDefault();
              setActiveQuery(null);
              return;
            }
            if (options.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setHighlightedIndex(
                  event.key === "ArrowDown"
                    ? (selectedIndex + 1) % options.length
                    : (selectedIndex - 1 + options.length) % options.length,
                );
                return;
              }
              if ((event.key === "Enter" || event.key === "Tab") && selectedOption !== undefined) {
                event.preventDefault();
                selectOption(selectedOption);
                return;
              }
            }
          }
          onKeyDown?.(event);
        }}
      />
      {activeQuery === null ? null : (
        <div
          id={listboxId}
          role="listbox"
          aria-label={activeQuery.kind === "thread" ? "Thread suggestions" : "Skill suggestions"}
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {loading ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">{loadingLabel}</div>
          ) : empty ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">{noOptionsLabel}</div>
          ) : options.length === 0 ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">{noMatchesLabel}</div>
          ) : (
            options.map((option, index) => (
              <div
                key={
                  option.kind === "skill"
                    ? `${option.skill.origin}:${option.skill.name}`
                    : option.thread.id
                }
                id={optionId(index)}
                role="option"
                aria-selected={index === selectedIndex}
                className={`cursor-pointer rounded px-2 py-1.5 ${
                  index === selectedIndex ? "bg-state-hover" : ""
                }`}
                onPointerEnter={() => setHighlightedIndex(index)}
                onPointerDown={(event) => {
                  event.preventDefault();
                  selectOption(option);
                }}
              >
                {option.kind === "skill" ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">/{option.skill.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {option.skill.origin}
                      </span>
                    </div>
                    {option.skill.description === null ? null : (
                      <div className="truncate text-xs text-muted-foreground">
                        {option.skill.description}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">@{option.thread.label}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {option.thread.id}
                    </span>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function SkillMentionTextarea(props: SkillMentionTextareaProps) {
  return <PromptMentionTextarea {...props} />;
}
