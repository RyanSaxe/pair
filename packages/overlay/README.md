# @ryansaxe/pair-overlay

Floating Shadow DOM annotation overlay for pair 1.0 artifacts, proxied local
apps, and session pages.

## Capabilities

- Mounts inside `#__pair_overlay_host__` without wrapping or mutating host page
  layout.
- Provides a free-placement vertical/horizontal dock with extensible host
  `dockActions` (including live count badges), Bell inbox, Command Sheet search
  modal, anchored Note and Ask popovers, dock-aware mobile selection pill,
  region screenshots, and a drawing stage.
- Displays live agent runs, thread reply jumps, delete undo, offline handoff,
  and past-revision or host status notices in one visualViewport-pinned Top-Edge
  Console with an expandable run list and ceiling retraction.
- Accepts host extensions through `dockActions`, `hostOwnsNavigation`,
  `pushStatus`, `sendDisabledReason`, and `suppressStatusPill`.
