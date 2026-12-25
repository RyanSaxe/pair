/** User-facing text for failed saves and stale review submissions. */
import { HttpTransportError } from "../transport.ts";

export const SAVE_ERROR_TEXT =
  "Could not save. Check connection and try again.";
export const STALE_SUBMISSION_ERROR_TEXT =
  "This round was already sent from another tab or device. Refresh to see the latest round.";

export function formatSubmissionError(err: unknown): string {
  if (err instanceof HttpTransportError && err.status === 409) {
    return err.serverError || STALE_SUBMISSION_ERROR_TEXT;
  }
  return err instanceof Error && err.message.includes("(409)")
    ? STALE_SUBMISSION_ERROR_TEXT
    : SAVE_ERROR_TEXT;
}
