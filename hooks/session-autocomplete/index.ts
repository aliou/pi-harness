/**
 * `@@` session autocomplete provider.
 *
 * On `@@<token>` in the input editor, searches the Sesame index for sessions
 * matching the token (or lists recent sessions for bare `@@`). On accept, the
 * completion inserts `@@<uuid>`. The `@@<uuid>` marker stays in the user
 * message verbatim. On submission, referenced sessions are resolved and the
 * read_session guidance is persisted as a hidden `session-ref` custom message
 * delivered alongside the user message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SessionRef } from "@harness/session-store";
import {
  buildSessionRefsContent,
  extractSessionIds,
  messageText,
  resolveSessionRef,
} from "@harness/session-store";
import { createSessionAutocompleteProvider } from "./provider";

/** Custom message type for the hidden session-reference guidance entry. */
const SESSION_REF_MESSAGE_TYPE = "session-ref";

export default async function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    const currentSessionId = ctx.sessionManager.getSessionId();
    const cwd = ctx.cwd;

    ctx.ui.addAutocompleteProvider((current) =>
      createSessionAutocompleteProvider(current, cwd, currentSessionId),
    );
  });

  // Resolve `@@<uuid>` markers in the outgoing message and persist the
  // read_session guidance as a hidden custom message. The markers stay in
  // the user message text.
  pi.on("input", async (event) => {
    const ids = extractSessionIds(messageText(event.text));
    if (ids.length === 0) return { action: "continue" };

    const resolved = await Promise.all(ids.map((id) => resolveSessionRef(id)));
    const refs = resolved.filter((ref): ref is SessionRef => ref != null);
    if (refs.length === 0) return { action: "continue" };

    pi.sendMessage(
      {
        customType: SESSION_REF_MESSAGE_TYPE,
        content: buildSessionRefsContent(refs),
        display: false,
        details: { ids: refs.map((ref) => ref.id) },
      },
      event.streamingBehavior
        ? { deliverAs: event.streamingBehavior }
        : undefined,
    );

    return { action: "continue" };
  });
}
