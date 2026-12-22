import type { ReactElement } from "react";
import { Monitor, Smartphone } from "lucide-react";
import type { LayoutBucket, StatusVisibility } from "../state/overlayPrefs.ts";

const VISIBILITY_OPTIONS: ReadonlyArray<{
  readonly id: StatusVisibility;
  readonly label: string;
}> = [
  { id: "visible", label: "Always" },
  { id: "active", label: "When active" },
  { id: "tucked", label: "Auto-tuck" },
  { id: "hidden", label: "Hidden" },
];

function VisibilityRow(props: {
  readonly label: string;
  readonly icon: ReactElement;
  readonly bucket: LayoutBucket;
  readonly value: StatusVisibility;
  readonly onChange: (bucket: LayoutBucket, value: StatusVisibility) => void;
}): ReactElement {
  return (
    <div className="settings-vis-row">
      <span className="settings-vis-label">
        {props.icon}
        <span>{props.label}</span>
      </span>
      <fieldset
        className="settings-seg"
        aria-label={`${props.label} working status visibility`}
      >
        {VISIBILITY_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className="settings-seg-btn"
            data-status-vis-bucket={props.bucket}
            data-status-vis-opt={opt.id}
            aria-pressed={props.value === opt.id}
            onClick={() => props.onChange(props.bucket, opt.id)}
          >
            <span>{opt.label}</span>
          </button>
        ))}
      </fieldset>
    </div>
  );
}

export function StatusVisibilitySetting(props: {
  readonly desktop: StatusVisibility;
  readonly compact: StatusVisibility;
  readonly onChange: (bucket: LayoutBucket, value: StatusVisibility) => void;
}): ReactElement {
  return (
    <div className="settings-group">
      <span className="settings-group-label">Working status</span>
      <div className="settings-vis-rows">
        <VisibilityRow
          label="Desktop"
          icon={<Monitor size={13} aria-hidden="true" />}
          bucket="desktop"
          value={props.desktop}
          onChange={props.onChange}
        />
        <VisibilityRow
          label="Mobile"
          icon={<Smartphone size={13} aria-hidden="true" />}
          bucket="compact"
          value={props.compact}
          onChange={props.onChange}
        />
      </div>
    </div>
  );
}
