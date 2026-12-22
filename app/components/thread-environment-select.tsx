import { TRIGGER_ENVIRONMENTS, type TriggerEnvironment } from "../../shared/model";
import { TRIGGER_ENVIRONMENT_LABELS } from "../labels";
import { SELECT_CLASS } from "../styles";

interface ThreadEnvironmentSelectProps {
  ariaLabel: string;
  value: TriggerEnvironment;
  disabled?: boolean;
  className?: string;
  onChange: (environment: TriggerEnvironment) => void;
}

export function ThreadEnvironmentSelect({
  ariaLabel,
  value,
  disabled,
  className = "",
  onChange,
}: ThreadEnvironmentSelectProps) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as TriggerEnvironment)}
      className={`${SELECT_CLASS} ${className}`}
    >
      {TRIGGER_ENVIRONMENTS.map((environment) => (
        <option key={environment} value={environment}>
          {TRIGGER_ENVIRONMENT_LABELS[environment]}
        </option>
      ))}
    </select>
  );
}
