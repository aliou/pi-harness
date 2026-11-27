import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  AD_EDITOR_STASH_CHANGED_EVENT,
  AD_PALETTE_READY_EVENT,
  AD_PALETTE_REGISTER_EVENT,
  type AdEditorStashChangedEvent,
} from "@harness/events";
import {
  determineAction,
  getStashContent,
  isLastEntryStashWithContent,
} from "./lib";

const STASH_CUSTOM_TYPE = "editor-stash";

function emitStashState(pi: ExtensionAPI, hasContent: boolean): void {
  pi.events.emit(AD_EDITOR_STASH_CHANGED_EVENT, {
    hasContent,
  } satisfies AdEditorStashChangedEvent);
}

function handleEditorStash(pi: ExtensionAPI, ctx: ExtensionContext): void {
  const editorText = ctx.ui.getEditorText();
  const stashContent = getStashContent(ctx.sessionManager.getEntries());
  const action = determineAction(editorText.length > 0, stashContent !== null);

  switch (action) {
    case "stash":
      ctx.ui.setEditorText("");
      pi.appendEntry(STASH_CUSTOM_TYPE, { content: editorText });
      emitStashState(pi, true);
      ctx.ui.notify("stash: editor content stashed", "info");
      break;
    case "pop": {
      const content = stashContent ?? "";
      ctx.ui.setEditorText(content);
      pi.appendEntry(STASH_CUSTOM_TYPE, { content: null });
      emitStashState(pi, false);
      ctx.ui.notify("stash: restored to editor", "info");
      break;
    }
    case "insert": {
      const content = stashContent ?? "";
      ctx.ui.pasteToEditor(content);
      pi.appendEntry(STASH_CUSTOM_TYPE, { content: null });
      emitStashState(pi, false);
      ctx.ui.notify("stash: inserted at cursor", "info");
      break;
    }
    case "empty-warn":
      ctx.ui.notify("stash is empty", "info");
      break;
  }
}

function registerPaletteCommands(pi: ExtensionAPI): void {
  const commands = [
    {
      id: "editor.stash",
      title: "Stash editor content",
      description: "Stash or restore editor content",
      keywords: ["save", "editor"],
    },
    {
      id: "editor.unstash",
      title: "Unstash editor content",
      description: "Restore or insert stashed content",
      keywords: ["restore", "pop", "editor"],
    },
  ];
  for (const command of commands) {
    pi.events.emit(AD_PALETTE_REGISTER_EVENT, {
      ...command,
      execute: (ctx: ExtensionContext) => handleEditorStash(pi, ctx),
    });
  }
}

export default function editorStashHook(pi: ExtensionAPI): void {
  registerPaletteCommands(pi);
  pi.events.on(AD_PALETTE_READY_EVENT, () => registerPaletteCommands(pi));

  pi.registerShortcut("ctrl+shift+s", {
    description: "Stash/unstash editor content",
    handler: (ctx) => handleEditorStash(pi, ctx),
  });

  pi.on("session_start", async (_event, ctx) => {
    const entries = ctx.sessionManager.getEntries();
    emitStashState(pi, isLastEntryStashWithContent(entries));
  });
}
