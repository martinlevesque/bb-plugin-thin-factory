import { useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_TRIGGER_ENVIRONMENT,
  isDefaultsReady,
  resolveThreadDefaults,
  type BoardTask,
  type ModelSelection,
  type PromptDraft,
  type ThreadDefaults,
  type TriggerEnvironment,
} from "../../../shared/model";
import { errorMessage } from "../../../shared/util";
import type { RunTaskInput } from "../../use-board-state";
import { usePromptMentionOptions } from "../../use-prompt-mention-options";
import {
  INPUT_CLASS,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON_SMALL,
  TEXTAREA_CLASS,
} from "../../styles";
import { MentionChips } from "../mention-chips";
import { ModalDialog } from "../modal-dialog";
import { ModelOverridePicker } from "../model-override-picker";
import { PromptMentionTextarea } from "../skill-mention-textarea";
import { ThreadEnvironmentSelect } from "../thread-environment-select";

interface ManualRunDialogProps {
  task: BoardTask;
  defaults: ThreadDefaults;
  onCancel: () => void;
  onStart: (input: RunTaskInput) => Promise<boolean>;
}

export function ManualRunDialog({
  task,
  defaults,
  onCancel,
  onStart,
}: ManualRunDialogProps) {
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState<TriggerEnvironment>(
    DEFAULT_TRIGGER_ENVIRONMENT,
  );
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [prompt, setPrompt] = useState<PromptDraft>({ text: "", mentions: [] });
  const [starting, setStarting] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startingRef = useRef(false);
  const { skills, threads, skillsError, threadsError } = usePromptMentionOptions();
  const promptEmpty = prompt.text.trim() === "";
  const ready = isDefaultsReady(resolveThreadDefaults(defaults, model));

  const start = async () => {
    if (startingRef.current || voiceActive || promptEmpty || !ready) return;
    startingRef.current = true;
    setStarting(true);
    setError(null);
    try {
      const started = await onStart({
        name,
        environment,
        prompt,
        ...(model === null ? {} : { model }),
      });
      if (started) onCancel();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void start();
  };

  return (
    <ModalDialog
      label={`Add run to ${task.key}`}
      onCancel={onCancel}
      cancelDisabled={starting}
      className="max-w-lg"
    >
      <form onSubmit={submit} className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">Add run to {task.key}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Starts with Plan mode and your configured model unless you pick another for this
            run.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            autoFocus
            type="text"
            aria-label={`Run name for ${task.key}`}
            placeholder="Name (optional)"
            value={name}
            maxLength={120}
            disabled={starting}
            onChange={(event) => setName(event.target.value)}
            className={`${INPUT_CLASS} min-w-0 flex-1`}
          />
          <ThreadEnvironmentSelect
            ariaLabel={`Environment for ${task.key}`}
            value={environment}
            disabled={starting}
            onChange={setEnvironment}
            className="shrink-0 text-xs"
          />
        </div>
        <ModelOverridePicker
          label={`Model for ${task.key}`}
          defaults={defaults}
          value={model}
          disabled={starting}
          allowDefaultReset={false}
          routing={{ kind: "project", projectId: task.projectId }}
          onChange={setModel}
        />
        <PromptMentionTextarea
          aria-label={`Run prompt for ${task.key}`}
          role="textbox"
          placeholder="Describe what this run should do… Type / for a skill or @ for a thread."
          skills={skills}
          threads={threads}
          value={prompt}
          disabled={starting}
          onValueChange={setPrompt}
          onVoiceInputActiveChange={setVoiceActive}
          className={TEXTAREA_CLASS}
        />
        <MentionChips prompt={prompt} onChange={setPrompt} />
        {skillsError === null ? null : (
          <p className="text-xs text-destructive">Skills unavailable: {skillsError}</p>
        )}
        {threadsError === null ? null : (
          <p className="text-xs text-destructive">Threads unavailable: {threadsError}</p>
        )}
        {ready ? null : (
          <p role="alert" className="text-xs text-destructive">
            Choose a default provider and model in Settings before starting threads.
          </p>
        )}
        {error === null ? null : (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="submit"
            className={PRIMARY_BUTTON}
            disabled={starting || voiceActive || promptEmpty || !ready}
          >
            {starting ? "Starting…" : "Start run"}
          </button>
          <button
            type="button"
            className={SECONDARY_BUTTON_SMALL}
            disabled={starting}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
