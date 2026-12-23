/**
 * Workbench thread reply composer (reusing the exact shared Composer card from
 * Thread modals) and message attachment renderer.
 */
import type { ReactElement, RefObject } from "react";
import { FileText } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { attachmentUrl } from "../transport.ts";
import { Composer } from "./Composer.tsx";

export interface WorkbenchReplyFormProps {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly onDraftChange: (text: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onEditDrawing: (att: Attachment) => void;
  readonly onOpenDraw: () => void;
  readonly onSubmit: () => void;
}

export function WorkbenchMessageAttachments(props: {
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="atts cw-msg-atts">
      {props.attachments.map((att) =>
        att.kind === "file" ? (
          <a
            key={att.id}
            href={attachmentUrl(att, props.targetApiBase)}
            target="_blank"
            rel="noopener noreferrer"
            className="att-file-chip"
          >
            <FileText size={12} aria-hidden="true" />
            <span>{att.fileName}</span>
          </a>
        ) : (
          <button
            key={att.id}
            type="button"
            className="att att-open"
            aria-label={`Preview ${att.fileName || "attachment"}`}
            onClick={() => props.onPreviewAttachment(att)}
          >
            <img
              src={attachmentUrl(att, props.targetApiBase)}
              alt={
                att.kind === "drawing"
                  ? "Drawing"
                  : att.fileName || "Attachment"
              }
            />
          </button>
        ),
      )}
    </div>
  );
}

function ReplyUploadStatus(props: {
  readonly uploading: boolean;
  readonly uploadError: string | null;
}): ReactElement | null {
  if (!props.uploading && !props.uploadError) return null;
  return (
    <div
      className={
        props.uploadError ? "cw-reply-status is-err" : "cw-reply-status"
      }
    >
      {props.uploadError ?? "Uploading…"}
    </div>
  );
}

export function WorkbenchReplyForm(
  props: WorkbenchReplyFormProps,
): ReactElement {
  return (
    <div className="cw-reply">
      <ReplyUploadStatus
        uploading={props.uploading}
        uploadError={props.uploadError}
      />
      <Composer
        mode="ask"
        value={props.draft}
        placeholder="Reply…"
        submitLabel="Send reply"
        attachments={props.attachments}
        apiBase={props.targetApiBase}
        textareaRef={props.composerRef}
        disabled={props.uploading}
        focusOnOpen={false}
        onChange={props.onDraftChange}
        onSubmit={props.onSubmit}
        onUploadFiles={props.onUploadFiles}
        onRemoveAttachment={props.onRemoveAttachment}
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, true)}
        onEditDrawing={props.onEditDrawing}
        onOpenDraw={props.onOpenDraw}
      />
    </div>
  );
}
