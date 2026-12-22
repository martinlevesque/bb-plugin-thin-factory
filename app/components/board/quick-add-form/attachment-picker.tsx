import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_LIMIT_LABEL,
} from "../../../../shared/model";
import { SECONDARY_BUTTON_SMALL } from "../../../styles";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface AttachmentPickerProps {
  files: readonly File[];
  error: string | null;
  disabled: boolean;
  onFilesChange: (files: File[]) => void;
  onErrorChange: (error: string | null) => void;
}

export function AttachmentPicker({
  files,
  error,
  disabled,
  onFilesChange,
  onErrorChange,
}: AttachmentPickerProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    if (disabled) {
      setMenuOpen(false);
      return;
    }
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [disabled, menuOpen]);

  const handleFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (picked.length === 0) return;
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of picked) {
      if (file.size > MAX_ATTACHMENT_BYTES) rejected.push(file.name);
      else accepted.push(file);
    }
    if (accepted.length > 0) onFilesChange([...files, ...accepted]);
    onErrorChange(
      rejected.length === 0
        ? null
        : `Files must be ${MAX_ATTACHMENT_LIMIT_LABEL} or smaller: ${rejected.join(", ")}`,
    );
  };

  const removeFile = (index: number) => {
    onFilesChange(files.filter((_, currentIndex) => currentIndex !== index));
    onErrorChange(null);
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            aria-label="Add attachment"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={disabled}
            onClick={() => setMenuOpen((open) => !open)}
            className={`${SECONDARY_BUTTON_SMALL} h-7 w-7 px-0 text-base leading-none`}
          >
            <span aria-hidden="true">+</span>
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute left-0 top-full z-20 mt-1 min-w-36 rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
            >
              <button
                type="button"
                role="menuitem"
                disabled={disabled}
                className="flex w-full items-center rounded px-2 py-1.5 text-left hover:bg-state-hover"
                onClick={() => {
                  setMenuOpen(false);
                  fileInputRef.current?.click();
                }}
              >
                Attach files
              </button>
            </div>
          ) : null}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-label="Attach files"
          tabIndex={-1}
          className="sr-only"
          disabled={disabled}
          onChange={handleFilesSelected}
        />
        {files.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {files.map((file, index) => (
              <span
                key={`${file.name}:${file.size}:${file.lastModified}:${index}`}
                className="inline-flex max-w-full items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs font-medium"
              >
                <span className="truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="text-muted-foreground">{formatFileSize(file.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  disabled={disabled}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => removeFile(index)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </>
  );
}
