import baseCss from "./base.css";
import composerCss from "./composer.css";
import consoleCss from "./console.css";
import dockCss from "./dock.css";
import interactionsCss from "./interactions.css";
import popoverCss from "./popover.css";
import proseCss from "./prose.css";
import sendAndOutlineCss from "./send-and-outline.css";
import settingsCss from "./settings.css";
import stageAndMarksCss from "./stage-and-marks.css";
import surfacesCss from "./surfaces.css";
import threadActionBarCss from "./thread-action-bar.css";
import threadCss from "./thread.css";
import tokensCss from "./tokens.css";
import workbenchHubsCss from "./workbench-hubs.css";
import workbenchPaneCss from "./workbench-pane.css";
import workbenchCss from "./workbench.css";

/** Concatenated overlay Shadow DOM stylesheet in deterministic cascade order. */
export const OVERLAY_CSS: string = [
  tokensCss,
  baseCss,
  surfacesCss,
  dockCss,
  consoleCss,
  popoverCss,
  sendAndOutlineCss,
  threadCss,
  proseCss,
  composerCss,
  workbenchCss,
  workbenchPaneCss,
  workbenchHubsCss,
  threadActionBarCss,
  interactionsCss,
  settingsCss,
  stageAndMarksCss,
].join("\n");
