/**
 * Accessible Radix UI overlay primitives for @/ui (lazy-split into `radix.js`):
 * Dialog, Popover, and Tooltip.
 */
import {
  Dialog as RadixDialog,
  Popover as RadixPopover,
  Tooltip as RadixTooltip,
} from "radix-ui";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { isValidElement } from "react";
import { cx } from "./classNames.ts";

function CloseIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export interface DialogProps {
  trigger?: ReactNode;
  title?: string;
  description?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

function renderDialogTrigger(trigger: ReactNode): ReactElement | null {
  if (!trigger) return null;
  if (isValidElement(trigger)) {
    return <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>;
  }
  return (
    <RadixDialog.Trigger className="pk-btn" data-variant="outline">
      {trigger}
    </RadixDialog.Trigger>
  );
}

export function Dialog(props: DialogProps): ReactElement {
  const describedByProps = props.description
    ? {}
    : { "aria-describedby": undefined };

  return (
    <RadixDialog.Root
      open={props.open}
      defaultOpen={props.defaultOpen}
      onOpenChange={props.onOpenChange}
    >
      {renderDialogTrigger(props.trigger)}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="pk-dialog-overlay" />
        <RadixDialog.Content
          className={cx("pk-dialog-content", props.className)}
          style={props.style}
          {...describedByProps}
        >
          <div className="pk-dialog-head">
            <div>
              {props.title ? (
                <RadixDialog.Title className="pk-dialog-title">
                  {props.title}
                </RadixDialog.Title>
              ) : (
                <RadixDialog.Title className="pk-sr-only">
                  Dialog
                </RadixDialog.Title>
              )}
              {props.description && (
                <RadixDialog.Description className="pk-dialog-desc">
                  {props.description}
                </RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close
              className="pk-dialog-close"
              aria-label="Close dialog"
            >
              <CloseIcon />
            </RadixDialog.Close>
          </div>
          <div className="pk-dialog-body">{props.children}</div>
          {props.footer && <div className="pk-dialog-foot">{props.footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface PopoverProps {
  trigger: ReactNode;
  children?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  style?: CSSProperties;
}

export function Popover(props: PopoverProps): ReactElement {
  return (
    <RadixPopover.Root
      open={props.open}
      defaultOpen={props.defaultOpen}
      onOpenChange={props.onOpenChange}
    >
      {isValidElement(props.trigger) ? (
        <RadixPopover.Trigger asChild>{props.trigger}</RadixPopover.Trigger>
      ) : (
        <RadixPopover.Trigger className="pk-btn" data-variant="outline">
          {props.trigger}
        </RadixPopover.Trigger>
      )}
      <RadixPopover.Portal>
        <RadixPopover.Content
          className={cx("pk-popover-content", props.className)}
          style={props.style}
          side={props.side ?? "bottom"}
          align={props.align ?? "center"}
          sideOffset={props.sideOffset ?? 6}
        >
          {props.children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

export interface TooltipProps {
  content: ReactNode;
  children?: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  delayDuration?: number;
  className?: string;
  style?: CSSProperties;
}

export function Tooltip(props: TooltipProps): ReactElement {
  return (
    <RadixTooltip.Provider delayDuration={props.delayDuration ?? 250}>
      <RadixTooltip.Root>
        {isValidElement(props.children) ? (
          <RadixTooltip.Trigger asChild>{props.children}</RadixTooltip.Trigger>
        ) : (
          <RadixTooltip.Trigger asChild>
            <span>{props.children}</span>
          </RadixTooltip.Trigger>
        )}
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            className={cx("pk-tooltip-content", props.className)}
            style={props.style}
            side={props.side ?? "top"}
            sideOffset={props.sideOffset ?? 6}
          >
            {props.content}
            <RadixTooltip.Arrow className="pk-tooltip-arrow" />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
