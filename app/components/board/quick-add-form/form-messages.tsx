interface FormMessagesProps {
  skillsError: string | null;
  threadsError: string | null;
  projectLinkError: string | null;
  configLoaded: boolean;
  defaultsReady: boolean;
  onOpenSettings: () => void;
}

export function FormMessages({
  skillsError,
  threadsError,
  projectLinkError,
  configLoaded,
  defaultsReady,
  onOpenSettings,
}: FormMessagesProps) {
  return (
    <>
      {skillsError === null ? null : (
        <p className="text-xs text-destructive">Skills unavailable: {skillsError}</p>
      )}
      {threadsError === null ? null : (
        <p className="text-xs text-destructive">Threads unavailable: {threadsError}</p>
      )}
      {projectLinkError !== null ? (
        <p className="text-xs text-muted-foreground">{projectLinkError}</p>
      ) : configLoaded && !defaultsReady ? (
        <p className="text-xs text-muted-foreground">
          Choose a default provider and model in Settings before starting threads.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={onOpenSettings}
          >
            Open settings
          </button>
        </p>
      ) : null}
    </>
  );
}
