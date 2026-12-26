import type {
  Attachment,
  Note,
  Submission,
} from "@ryansaxe/pair-protocol/overlay-types";
import { type ReactElement, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  findNoteOutcome,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
} from "../store/anchorReveal.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../lib/markdown.tsx";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Fold } from "./OverlayControls.tsx";

function OriginalNoteFold(props: { readonly text: string }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div className="orig-note-fold ov-fg-2" data-open={open ? "true" : "false"}>
      <button
        type="button"
        className="orig-note-toggle ov-inline ov-gap-4"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ChevronRight size={12} className="orig-note-chev" aria-hidden="true" />
        <span>Original note</span>
      </button>
      <Fold
        className="orig-note-body-fold"
        innerClassName="orig-note-body-inner"
        open={open}
      >
        <div className="orig-note-content ov-fg">
          {renderBlockMarkdown(props.text)}
        </div>
      </Fold>
    </div>
  );
}

export function SubmittedNoteView(props: {
  readonly note: Note;
  readonly submissions: readonly Submission[];
  readonly readOnlyNotes: boolean;
  readonly apiBase: string;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onDeleteNote: () => void;
}): ReactElement {
  const { note, submissions, readOnlyNotes, apiBase } = props;
  const outcome = findNoteOutcome(note.id, submissions);
  let footerLabel = "Sent in review";
  if (outcome) footerLabel = "Addressed in latest update";
  else if (readOnlyNotes) footerLabel = "Read-only snapshot";
  return (
    <div className="submitted-note-body ov-col ov-gap-8">
      {outcome ? (
        <>
          <div
            className="note-outcome-card ov-col ov-gap-4"
            data-result={outcome.result}
          >
            <div className="note-outcome-hd ov-row ov-gap-6">
              <span
                className={OUTCOME_DOT_CLASS[outcome.result]}
                aria-hidden="true"
              />
              <b>Agent · {OUTCOME_LABEL[outcome.result]}</b>
            </div>
            <div className="note-outcome-text ov-fg">
              {renderInlineMarkdown(outcome.text)}
            </div>
          </div>
          <OriginalNoteFold text={note.text} />
        </>
      ) : (
        <div className="orig-note-content ov-fg">
          {renderBlockMarkdown(note.text)}
        </div>
      )}
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={apiBase}
        className="sh-atts ov-row ov-gap-6"
        itemClassName="sh-att"
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
      <div className="submitted-note-ft ov-split ov-fg-3 ov-gap-8">
        <span>{footerLabel}</span>
        {!readOnlyNotes && (
          <button
            type="button"
            className="btn-link ov-inline ov-fg-2 ov-gap-4 danger"
            onClick={props.onDeleteNote}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}
