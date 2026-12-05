/**
 * `@rex:` autocomplete provider for rex session and block references.
 *
 * On `@rex:<token>` in the input editor, lists matching rex sessions and
 * blocks. On accept, the completion inserts `@rex:session:<id>` or
 * `@rex:block:<id>`. The markers stay in the user message verbatim. On
 * submission, the rex guidance is persisted as a hidden `rex-ref` custom
 * message delivered alongside the user message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRexAutocompleteProvider } from "./provider";

const REX_REF_MESSAGE_TYPE = "rex-ref";

export default function (pi: ExtensionAPI) {
  if (!process.env.REX_BLOCK) return;

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.addAutocompleteProvider((current) =>
      createRexAutocompleteProvider(current, pi, {
        blockId: process.env.REX_BLOCK,
      }),
    );
  });

  pi.on("input", (event) => {
    const refs = extractRexRefs(event.text);
    if (refs.length === 0) return { action: "continue" };

    pi.sendMessage(
      {
        customType: REX_REF_MESSAGE_TYPE,
        content: refs.map(buildGuidanceBlock).join("\n\n"),
        display: false,
        details: { refs: refs.map(({ kind, id }) => ({ kind, id })) },
      },
      event.streamingBehavior
        ? { deliverAs: event.streamingBehavior }
        : undefined,
    );

    return { action: "continue" };
  });
}

interface RexRef {
  kind: "session" | "block";
  id: string;
  label: string;
}

function extractRexRefs(text: string): RexRef[] {
  const refs: RexRef[] = [];
  const re = /(^|\s)@rex:(session|block):([^\s`"]+)/g;
  for (const match of text.matchAll(re)) {
    refs.push({
      kind: match[2] as RexRef["kind"],
      id: match[3] ?? "",
      label: match[0].trim(),
    });
  }
  return refs;
}

const KIND_GUIDANCE: Record<RexRef["kind"], string> = {
  session:
    "Inspect it with `rex session inspect <id> --json` (windows, focused panes, layout), list its panes with `rex block ls -s <id> --json`, and target its commands with `-s <id>`.",
  block:
    'Target it with `-b <id>`: read output with `rex capture -b <id>`, type with `rex send -b <id> --text "..."`, press keys with `rex send-key -b <id> --key enter` (never send a newline as text), and close with `rex api call block.close` given `{session_id, block_id}`. The block\'s session ID appears in its `@rex:block:` value after `block:` in most listings, or find it with `rex ls --json` and `rex session inspect <session> --json`.',
};

function buildGuidanceBlock(ref: RexRef): string {
  return `"${ref.label}" is a reference to a rex ${ref.kind} with ID \`${ref.id}\`. ${KIND_GUIDANCE[ref.kind]}`;
}
