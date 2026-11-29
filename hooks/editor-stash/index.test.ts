import type {
  ExtensionAPI,
  ExtensionCommandContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import {
  AD_EDITOR_STASH_CHANGED_EVENT,
  AD_PALETTE_READY_EVENT,
  AD_PALETTE_REGISTER_EVENT,
  type AdPaletteCommand,
} from "@harness/events";
import { assert, describe, expect, it, vi } from "vitest";
import editorStashHook from "./index";

function setup() {
  const events = createEventBus();
  const commands = new Map<string, AdPaletteCommand>();
  events.on(AD_PALETTE_REGISTER_EVENT, (data) => {
    const command = data as AdPaletteCommand;
    commands.set(command.id, command);
  });
  const pi = {
    events,
    appendEntry: vi.fn(),
    registerShortcut: vi.fn(),
    on: vi.fn(),
  } as unknown as ExtensionAPI;
  editorStashHook(pi);
  events.emit(AD_PALETTE_READY_EVENT, undefined);
  return { pi, commands };
}

function createContext(editorText: string, entries: SessionEntry[] = []) {
  return {
    sessionManager: { getEntries: () => entries },
    ui: {
      getEditorText: () => editorText,
      setEditorText: vi.fn(),
      pasteToEditor: vi.fn(),
      notify: vi.fn(),
    },
  } as unknown as ExtensionCommandContext;
}

function stashEntry(content: string): SessionEntry {
  return {
    type: "custom",
    customType: "editor-stash",
    data: { content },
  } as SessionEntry;
}

function getCommand(
  commands: Map<string, AdPaletteCommand>,
  id: string,
): AdPaletteCommand & {
  execute: (ctx: ExtensionCommandContext) => void | Promise<void>;
} {
  const command = commands.get(id);
  assert(command, `Missing palette command ${id}`);
  assert(command.execute, `Missing execute callback ${id}`);
  return command as AdPaletteCommand & {
    execute: (ctx: ExtensionCommandContext) => void | Promise<void>;
  };
}

describe("editor stash palette commands", () => {
  it("stashes editor content and clears the editor", async () => {
    const { pi, commands } = setup();
    const ctx = createContext("draft");
    const stateChanged = vi.fn();
    pi.events.on(AD_EDITOR_STASH_CHANGED_EVENT, stateChanged);

    await getCommand(commands, "editor.stash").execute(ctx);

    expect(ctx.ui.setEditorText).toHaveBeenCalledWith("");
    expect(pi.appendEntry).toHaveBeenCalledWith("editor-stash", {
      content: "draft",
    });
    expect(stateChanged).toHaveBeenCalledWith({ hasContent: true });
  });

  it("restores stashed content into an empty editor", async () => {
    const { pi, commands } = setup();
    const ctx = createContext("", [stashEntry("saved")]);

    await getCommand(commands, "editor.unstash").execute(ctx);

    expect(ctx.ui.setEditorText).toHaveBeenCalledWith("saved");
    expect(pi.appendEntry).toHaveBeenCalledWith("editor-stash", {
      content: null,
    });
  });

  it("inserts stashed content when the editor has text", async () => {
    const { pi, commands } = setup();
    const ctx = createContext("draft", [stashEntry("saved")]);

    await getCommand(commands, "editor.unstash").execute(ctx);

    expect(ctx.ui.pasteToEditor).toHaveBeenCalledWith("saved");
    expect(ctx.ui.setEditorText).not.toHaveBeenCalled();
    expect(pi.appendEntry).toHaveBeenCalledWith("editor-stash", {
      content: null,
    });
  });

  it("warns when both the editor and stash are empty", async () => {
    const { commands } = setup();
    const ctx = createContext("");

    await getCommand(commands, "editor.stash").execute(ctx);

    expect(ctx.ui.notify).toHaveBeenCalledWith("stash is empty", "info");
  });
});
