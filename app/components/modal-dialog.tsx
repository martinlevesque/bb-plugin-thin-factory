import type { ReactNode } from "react";
import { createPortal } from "react-dom";

interface ModalDialogProps {
  label: string;
  children: ReactNode;
  onCancel: () => void;
  cancelDisabled?: boolean;
  className?: string;
}

export function ModalDialog({
  label,
  children,
  onCancel,
  cancelDisabled = false,
  className = "max-w-md",
}: ModalDialogProps) {
  return createPortal(
    <div
      data-modal-overlay="true"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented && !cancelDisabled) {
            event.preventDefault();
            onCancel();
          }
        }}
        className={`w-full rounded-lg border border-border bg-background p-4 shadow-lg ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
