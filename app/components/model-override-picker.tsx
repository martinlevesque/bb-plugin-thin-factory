import { experimental_ProviderModelPicker as ProviderModelPicker } from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalProviderModelPickerRouting,
  ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import {
  modelSelectionFromDefaults,
  type ModelSelection,
  type ThreadDefaults,
} from "../../shared/model";
import { SECONDARY_BUTTON_SMALL } from "../styles";

function toModelSelection(value: ExperimentalProviderModelPickerValue): ModelSelection {
  return {
    providerId: value.providerId.trim(),
    model: value.model.trim(),
    reasoningLevel: value.reasoningLevel.trim(),
    ...(value.serviceTier !== undefined && value.serviceTier !== ""
      ? { serviceTier: value.serviceTier }
      : {}),
  };
}

interface ModelOverridePickerProps {
  label: string;
  defaults: ThreadDefaults;
  value: ModelSelection | null;
  disabled?: boolean;
  allowDefaultReset?: boolean;
  routing?: ExperimentalProviderModelPickerRouting;
  onChange: (model: ModelSelection | null) => void;
}

export function ModelOverridePicker({
  label,
  defaults,
  value,
  disabled,
  allowDefaultReset = true,
  routing,
  onChange,
}: ModelOverridePickerProps) {
  const pickerValue = value ?? modelSelectionFromDefaults(defaults);
  const showsDefaultValue = value === null && allowDefaultReset;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap items-center gap-1.5"
    >
      <span className="text-xs text-muted-foreground">
        {showsDefaultValue ? "Model (default):" : "Model:"}
      </span>
      <ProviderModelPicker
        value={pickerValue}
        disabled={disabled}
        routing={routing}
        onChange={(next) => onChange(toModelSelection(next))}
      />
      {allowDefaultReset && value !== null ? (
        <button
          type="button"
          className={SECONDARY_BUTTON_SMALL}
          disabled={disabled}
          aria-label="Use default model"
          onClick={() => onChange(null)}
        >
          Use default
        </button>
      ) : null}
    </div>
  );
}
