import type { ReactNode } from "react";

export function PageFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div
        className={`mx-auto box-border w-full space-y-4 p-4 md:p-5 ${wide ? "max-w-6xl" : "max-w-3xl"}`}
      >
        {children}
      </div>
    </div>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}
