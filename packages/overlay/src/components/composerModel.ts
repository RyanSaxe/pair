/** Keyboard, file drop, and focus behavior behind the shared Composer. */
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";

export interface ComposerProps {
  variant?: "default" | "embedded";
  mode?: "note" | "ask";
  value: string;
  placeholder: string;
  submitLabel?: string;
  inputId?: string;
  fieldId?: string;
  maxLength?: number;
  accept?: string;
  rows?: number;
  uploading?: boolean;
  attachDisabled?: boolean;
  submitOnCtrlEnterOnly?: boolean;
  attachments: readonly Attachment[];
  apiBase: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  focusOnOpen?: boolean;
  fill?: boolean;
  includeInReview?: boolean;
  onModeChange?: (mode: "note" | "ask") => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onUploadImage?: (file: File) => void;
  onUploadFiles?: (files: readonly File[]) => void;
  onRemoveAttachment?: (attachmentId: string) => void;
  onPreviewAttachment?: (attachment: Attachment) => void;
  onEditDrawing?: (attachment: Attachment) => void;
  onOpenDraw?: () => void;
  onToggleIncludeInReview?: () => void;
  rightSlot?: ReactNode;
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

function extractImageFiles(files: FileList | null | undefined): File[] {
  if (!files) return [];
  return Array.from(files).filter(
    (f) => f.type.startsWith("image/") || IMAGE_FILE_EXT_RE.test(f.name),
  );
}

function extractPastedImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromFiles = extractImageFiles(data.files);
  if (fromFiles.length > 0) return fromFiles;
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

function dispatchUploadedFiles(
  files: readonly File[],
  onUploadFiles?: (files: readonly File[]) => void,
  onUploadImage?: (file: File) => void,
): void {
  if (files.length === 0) return;
  if (onUploadFiles) {
    onUploadFiles(files);
    return;
  }
  if (!onUploadImage) return;
  for (const file of files) onUploadImage(file);
}

function isTextareaFocused(el: HTMLTextAreaElement | null): boolean {
  if (!el) return false;
  const root = el.getRootNode();
  return (
    (root instanceof ShadowRoot
      ? root.activeElement
      : document.activeElement) === el
  );
}

const isShiftTabKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  event.key === "Tab" &&
  event.shiftKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey;

const isCtrlEnterKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  (event.metaKey || event.ctrlKey) && event.key === "Enter";

const isPlainEnterKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  event.key === "Enter" && !event.shiftKey && !event.altKey;

export function handleComposerKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  opts: {
    readonly submitOnCtrlEnterOnly?: boolean;
    readonly mode: "note" | "ask";
    readonly canSubmit: boolean;
    readonly onModeChange?: (mode: "note" | "ask") => void;
    readonly onSubmit: () => void;
  },
): void {
  if (event.nativeEvent.isComposing) return;
  if (opts.submitOnCtrlEnterOnly) {
    if (isCtrlEnterKey(event)) {
      event.preventDefault();
      opts.onSubmit();
    }
    return;
  }
  if (isShiftTabKey(event) && opts.onModeChange) {
    event.preventDefault();
    event.stopPropagation();
    opts.onModeChange(opts.mode === "note" ? "ask" : "note");
    return;
  }
  if (isPlainEnterKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (opts.canSubmit) opts.onSubmit();
  }
}

export function useComposerFileDrop(
  props: ComposerProps,
  uploadEnabled: boolean,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
) {
  const [draggingOver, setDraggingOver] = useState(false);
  return {
    draggingOver,
    onDragOver: (event: DragEvent<HTMLDivElement>): void => {
      if (!uploadEnabled) return;
      event.preventDefault();
      setDraggingOver(true);
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>): void => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return;
      }
      setDraggingOver(false);
    },
    onDrop: (event: DragEvent<HTMLDivElement>): void => {
      event.preventDefault();
      setDraggingOver(false);
      if (!uploadEnabled) return;
      const files = props.onUploadFiles
        ? Array.from(event.dataTransfer?.files ?? [])
        : extractImageFiles(event.dataTransfer?.files);
      if (files.length === 0) return;
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
      textareaRef.current?.focus({ preventScroll: true });
    },
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      if (!uploadEnabled) return;
      const files = extractPastedImages(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
    },
    onFileChange: (event: ChangeEvent<HTMLInputElement>): void => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
      event.target.value = "";
      textareaRef.current?.focus({ preventScroll: true });
    },
  };
}

export function useTextareaFocusSnapshot(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
): { capture: () => void; restore: () => void } {
  const snapRef = useRef<{
    focused: boolean;
    start: number | null;
    end: number | null;
  }>({ focused: false, start: null, end: null });
  return {
    capture: () => {
      const el = textareaRef.current;
      const focused = isTextareaFocused(el);
      snapRef.current = {
        focused,
        start: focused ? (el?.selectionStart ?? null) : null,
        end: focused ? (el?.selectionEnd ?? null) : null,
      };
    },
    restore: () => {
      const snap = snapRef.current;
      snapRef.current = { focused: false, start: null, end: null };
      const el = textareaRef.current;
      if (!snap.focused || !el || isTextareaFocused(el)) return;
      el.focus({ preventScroll: true });
      if (snap.start === null || snap.end === null) return;
      try {
        el.setSelectionRange(snap.start, snap.end);
      } catch {
        // Ignore selection errors on unsupported environments
      }
    },
  };
}
