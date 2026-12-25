/** Settings picker that places the dock and the status bar on viewport edges. */
import type { ReactElement } from "react";
import { useState } from "react";
import {
  DOCK_SLOT_META,
  isStatusSlot,
  type DockSlot,
} from "../dock/dockGeometry.ts";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  setAttachToFrame,
  setBarPlacementSlot,
  type LayoutBucket,
  type PlacementTarget,
} from "../state/overlayPrefs.ts";
import { OverlaySwitch } from "./OverlayControls.tsx";
import { SegmentedFieldset, SettingsRow } from "./SettingsTabs.tsx";

function isSlotAllowed(
  slotId: DockSlot,
  target: PlacementTarget,
  bucket: LayoutBucket,
): boolean {
  if (bucket === "compact") return slotId === "tc" || slotId === "bc";
  return target === "status" ? isStatusSlot(slotId) : true;
}

const EDGE_SLOTS: ReadonlyArray<{
  readonly slots: readonly DockSlot[];
  readonly groupClass: string;
  readonly buttonClass: string;
}> = [
  {
    slots: ["tl", "tc", "tr"],
    groupClass: "settings-slot-top ov-gap-8",
    buttonClass: "settings-slot-btn is-horiz is-top",
  },
  {
    slots: ["lt", "lm", "lb"],
    groupClass: "settings-slot-rail ov-col ov-gap-6 is-left",
    buttonClass: "settings-slot-btn is-vert",
  },
  {
    slots: ["rt", "rm", "rb"],
    groupClass: "settings-slot-rail ov-col ov-gap-6 is-right",
    buttonClass: "settings-slot-btn is-vert",
  },
  {
    slots: ["bl", "bc", "br"],
    groupClass: "settings-slot-bottom ov-gap-8",
    buttonClass: "settings-slot-btn is-horiz",
  },
];

const BAR_LABELS: Readonly<Record<PlacementTarget, string>> = {
  dock: "Dock",
  status: "Status bar",
};
const BAR_OPTIONS: ReadonlyArray<{
  readonly id: PlacementTarget;
  readonly label: string;
}> = [
  { id: "dock", label: BAR_LABELS.dock },
  { id: "status", label: BAR_LABELS.status },
];

export function DockPlacementGroup(props: {
  readonly bucket: LayoutBucket;
}): ReactElement {
  const { bucket } = props;
  const prefs = useOverlayPrefsLive();
  const { config } = useOverlayContext();
  const [target, setTarget] = useState<PlacementTarget>("dock");
  const other: PlacementTarget = target === "dock" ? "status" : "dock";
  const bars = bucket === "compact" ? prefs.compact : prefs.desktop;
  const slotOf = { dock: bars.dockSlot, status: bars.statusSlot };

  const renderSlot = (slot: DockSlot, className: string): ReactElement => {
    const { shortLabel } = DOCK_SLOT_META[slot];
    const isOther = slotOf[other] === slot;
    const label = `${BAR_LABELS[target]} at ${shortLabel}`;
    return (
      <button
        key={slot}
        type="button"
        className={className}
        {...{ [`data-${target}-slot`]: slot }}
        data-other-bar={isOther ? "true" : undefined}
        title={isOther ? `${BAR_LABELS[other]} is here · Click to swap` : label}
        aria-label={
          isOther ? `${label} (currently ${BAR_LABELS[other]})` : label
        }
        aria-pressed={slotOf[target] === slot}
        disabled={!isSlotAllowed(slot, target, bucket)}
        onClick={() => setBarPlacementSlot({ bucket, target, slot })}
      />
    );
  };

  return (
    <div className="ov-col ov-gap-8">
      <span className="settings-group-label ov-fg-2">Bar placement</span>
      <div className="settings-slot-stage">
        <fieldset
          className="settings-slot-frame"
          aria-label={`${BAR_LABELS[target]} position on viewport edge`}
        >
          <span
            className="settings-slot-preview-lines ov-gap-6"
            aria-hidden="true"
          >
            <span />
            <span />
            <span />
          </span>
          {EDGE_SLOTS.map((edge) => (
            <div key={edge.groupClass} className={edge.groupClass}>
              {edge.slots.map((slot) => renderSlot(slot, edge.buttonClass))}
            </div>
          ))}
        </fieldset>
        <div className="settings-slot-side ov-col ov-min0">
          <SegmentedFieldset
            ariaLabel="Bar to position"
            value={target}
            options={BAR_OPTIONS}
            onSelect={setTarget}
          />
          <div className="settings-slot-meta ov-gap-4">
            {BAR_OPTIONS.map(({ id, label }) => (
              <div
                key={id}
                className="settings-slot-meta-row ov-split ov-fg-3 ov-gap-8"
                data-active={target === id ? "true" : undefined}
              >
                <span>{label}</span>
                <span className="settings-slot-meta-v ov-fg-2">
                  {DOCK_SLOT_META[slotOf[id]].shortLabel}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {config.frameSelector && bucket === "desktop" && (
        <SettingsRow
          label="Attach dock to page frame"
          description="Fuse onto the page edge when outer space allows."
        >
          <OverlaySwitch
            label="Attach dock to page frame"
            checked={prefs.desktop.attachToFrame}
            dataAttr={{ "data-attach-frame-toggle": "true" }}
            onChange={setAttachToFrame}
          />
        </SettingsRow>
      )}
    </div>
  );
}
