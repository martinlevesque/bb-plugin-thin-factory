export function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (typeof cause === "object" && cause !== null) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}

let graphemeSegmenter: Intl.Segmenter | null | undefined;

function splitGraphemes(value: string): string[] {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
        : null;
  }
  if (graphemeSegmenter === null) return Array.from(value);
  return Array.from(
    graphemeSegmenter.segment(value),
    (entry) => entry.segment,
  );
}

export function clipText(value: string, max: number): string {
  const trimmed = value.trim();
  if (max <= 0) return "";
  if (trimmed.length <= max) return trimmed;
  if (max === 1) return "…";
  const budget = max - 1;
  let clipped = "";
  for (const grapheme of splitGraphemes(trimmed)) {
    if (clipped.length + grapheme.length > budget) break;
    clipped += grapheme;
  }
  return `${clipped.trimEnd()}…`;
}
