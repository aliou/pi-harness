import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import {
  createEventBus,
  VIRTUAL_MODEL_STATE_ENTRY,
} from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import {
  AD_PALETTE_OPEN_EVENT,
  AD_PALETTE_READY_EVENT,
  AD_PALETTE_REGISTER_EVENT,
  type AdPaletteCommand,
  FAST_STATUS_REQUEST_EVENT,
  FLEX_STATUS_REQUEST_EVENT,
} from "@harness/events";
import { assert, describe, expect, it, vi } from "vitest";
import paletteHook from "./index";

type TestPi = ExtensionAPI & {
  openShortcut: (key: string, ctx: ExtensionContext) => Promise<void>;
};

function createPi(beforeLoad?: (pi: TestPi) => void): TestPi {
  const shortcuts = new Map<
    string,
    { handler: (ctx: ExtensionContext) => Promise<void> | void }
  >();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: never) => Promise<void> }
  >();
  let activeContext: ExtensionContext | undefined;
  const pi = {
    events: createEventBus(),
    getCommands: vi.fn(() => [
      { name: "fast", source: "extension" },
      { name: "flex", source: "extension" },
    ]),
    sendUserMessage: vi.fn(async (content: string) => {
      if (content !== "/palette" || !activeContext) return;
      const command = commands.get("palette");
      assert(command, "Missing palette command");
      await command.handler("", activeContext as never);
    }),
    registerCommand: vi.fn((name, command) => commands.set(name, command)),
    registerShortcut: vi.fn((key, shortcut) => shortcuts.set(key, shortcut)),
    openShortcut: async (key: string, ctx: ExtensionContext) => {
      const shortcut = shortcuts.get(key);
      assert(shortcut, `Missing shortcut ${key}`);
      activeContext = ctx;
      try {
        await shortcut.handler(ctx);
      } finally {
        activeContext = undefined;
      }
    },
  } as unknown as TestPi;
  beforeLoad?.(pi);
  paletteHook(pi);
  return pi;
}

function command(id: string): AdPaletteCommand {
  return { id, title: id, execute: vi.fn() };
}

function createContext(
  options: {
    select?: boolean;
    query?: string;
    model?: { provider: string; id: string; api: string };
    availableModels?: { provider: string; id: string; api: string }[];
    branch?: unknown[];
  } = {},
) {
  let picker: Component | undefined;
  const custom = vi.fn(
    async (factory: Parameters<ExtensionUIContext["custom"]>[0]) => {
      let selected: unknown;
      picker = await factory(
        {
          terminal: { columns: 80, rows: 24 },
          requestRender: vi.fn(),
        } as unknown as TUI,
        { fg: (_color: string, text: string) => text } as never,
        {
          matches: (data: string, action: string) =>
            (options.select &&
              data === "\r" &&
              action === "tui.select.confirm") ||
            (data === "\u001b" && action === "tui.select.cancel") ||
            (data === "\u001b[A" && action === "tui.select.up") ||
            (data === "\u001b[B" && action === "tui.select.down"),
        } as never,
        (value: unknown) => {
          selected = value;
        },
      );
      for (const character of options.query ?? "") {
        picker.handleInput?.(character);
      }
      if (options.select) picker.handleInput?.("\r");
      return selected;
    },
  );
  const model = options.model ?? {
    provider: "openai",
    id: "gpt-5",
    api: "openai-responses",
  };
  const ctx = {
    model,
    modelRegistry: {
      getAvailable: () => options.availableModels ?? [model],
    },
    sessionManager: { getBranch: () => options.branch ?? [] },
    compact: vi.fn(),
    reload: vi.fn(),
    ui: { custom, notify: vi.fn() },
  } as unknown as ExtensionCommandContext;
  return { ctx, getPicker: () => picker };
}

describe("palette hook", () => {
  it("accepts registrations before and after the ready handshake", async () => {
    const early = command("early");
    const late = command("late");
    const pi = createPi((current) => {
      current.events.emit(AD_PALETTE_REGISTER_EVENT, early);
      current.events.on(AD_PALETTE_READY_EVENT, () => {
        current.events.emit(AD_PALETTE_REGISTER_EVENT, early);
      });
    });
    pi.events.emit(AD_PALETTE_REGISTER_EVENT, late);
    const { ctx, getPicker } = createContext();

    await pi.openShortcut("ctrl+p", ctx);

    const picker = getPicker();
    assert(picker);
    const titles = picker.render(72).join("\n");
    expect(titles).toContain("early");
    expect(titles).toContain("late");
  });

  it("executes the selected registration callback", async () => {
    const registered = command("external.callback");
    const pi = createPi((current) => {
      current.events.on(AD_PALETTE_READY_EVENT, () => {
        current.events.emit(AD_PALETTE_REGISTER_EVENT, registered);
      });
    });
    const { ctx } = createContext({ select: true, query: "external" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(registered.execute).toHaveBeenCalledWith(ctx);
  });

  it("keeps multi-selection inside the palette overlay", async () => {
    const onConfirm = vi.fn();
    const registered: AdPaletteCommand = {
      id: "skills.relevance",
      title: "Select skill relevance hints",
      multiSelect: () => ({
        items: [
          { value: "alpha", label: "alpha" },
          { value: "beta", label: "beta" },
        ],
        selectedValues: ["alpha"],
        onConfirm,
      }),
    };
    const pi = createPi((current) => {
      current.events.on(AD_PALETTE_READY_EVENT, () => {
        current.events.emit(AD_PALETTE_REGISTER_EVENT, registered);
      });
    });
    const { ctx, getPicker } = createContext({
      select: true,
      query: "skill relevance",
    });

    await pi.openShortcut("ctrl+p", ctx);
    const picker = getPicker();
    assert(picker);
    const skillView = picker.render(72).join("\n");
    expect(skillView).toContain("Command palette");
    expect(skillView).toContain("[x] alpha");
    expect(skillView).not.toContain("Skill relevance hints");
    expect(ctx.ui.custom).toHaveBeenCalledOnce();

    picker.handleInput?.(" ");
    picker.handleInput?.("\u001b[B");
    picker.handleInput?.(" ");
    picker.handleInput?.("\u0013");
    expect(onConfirm).toHaveBeenCalledWith(["beta"]);
    expect(ctx.ui.custom).toHaveBeenCalledOnce();
  });

  it("returns from multi-selection to commands on escape", async () => {
    const registered: AdPaletteCommand = {
      id: "skills.relevance",
      title: "Select skill relevance hints",
      multiSelect: () => ({
        items: [{ value: "alpha", label: "alpha" }],
        selectedValues: [],
        onConfirm: vi.fn(),
      }),
    };
    const pi = createPi((current) => {
      current.events.on(AD_PALETTE_READY_EVENT, () => {
        current.events.emit(AD_PALETTE_REGISTER_EVENT, registered);
      });
    });
    const { ctx, getPicker } = createContext({
      select: true,
      query: "skill relevance",
    });

    await pi.openShortcut("ctrl+p", ctx);
    const picker = getPicker();
    assert(picker);
    picker.handleInput?.("\u001b");

    const commandView = picker.render(72).join("\n");
    expect(commandView).toContain("Command palette");
    expect(commandView).toContain("Compact session");
    expect(commandView).not.toContain("[ ] alpha");
    expect(ctx.ui.custom).toHaveBeenCalledOnce();
  });

  it("compacts through the extension context", async () => {
    const pi = createPi();
    const { ctx } = createContext({ select: true, query: "Compact session" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(ctx.compact).toHaveBeenCalledOnce();
    const options = vi.mocked(ctx.compact).mock.calls[0]?.[0];
    assert(options);
    options.onComplete?.({} as never);
    expect(ctx.ui.notify).toHaveBeenCalledWith("Compaction completed", "info");
  });

  it("reloads through the command context", async () => {
    const pi = createPi();
    const { ctx } = createContext({ select: true, query: "Reload" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(ctx.reload).toHaveBeenCalledOnce();
  });

  it("dispatches fast through Pi's extension command pipeline", async () => {
    const pi = createPi();
    const { ctx } = createContext({ select: true, query: "fast mode" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("dispatches flex through Pi's extension command pipeline", async () => {
    const pi = createPi();
    const { ctx } = createContext({
      select: true,
      query: "flex mode",
      model: { provider: "neuralwatt", id: "m1", api: "neuralwatt" },
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/flex", {
      expandPromptTemplates: true,
    });
  });

  it("shows enabled fast mode as a disable action", async () => {
    const pi = createPi((current) => {
      current.events.on(FAST_STATUS_REQUEST_EVENT, (request: unknown) => {
        (request as { reply: (status: unknown) => void }).reply({
          enabled: true,
          pending: false,
        });
      });
    });
    const { ctx, getPicker } = createContext({
      select: true,
      query: "Disable fast",
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(getPicker()?.render(72).join("\n")).toContain("Disable fast mode");
    expect(pi.sendUserMessage).toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("shows enabled flex mode as a disable action", async () => {
    const pi = createPi((current) => {
      current.events.on(FLEX_STATUS_REQUEST_EVENT, (request: unknown) => {
        (request as { reply: (status: unknown) => void }).reply({
          enabled: true,
          pending: false,
        });
      });
    });
    const { ctx, getPicker } = createContext({
      select: true,
      query: "Disable flex",
      model: { provider: "neuralwatt", id: "m1-flex", api: "neuralwatt" },
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(getPicker()?.render(72).join("\n")).toContain("Disable flex mode");
    expect(pi.sendUserMessage).toHaveBeenCalledWith("/flex", {
      expandPromptTemplates: true,
    });
  });

  it("does not execute fast mode for an unsupported model", async () => {
    const pi = createPi();
    const { ctx, getPicker } = createContext({
      select: true,
      query: "fast mode",
      model: { provider: "google", id: "gemini-3", api: "google" },
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(getPicker()?.render(72).join("\n")).not.toContain(
      "Not supported by the current model",
    );
    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("resolves fast support through a virtual model route", async () => {
    const pi = createPi();
    const { ctx } = createContext({
      select: true,
      query: "fast mode",
      model: { provider: "latest", id: "gpt-sol", api: "pi-virtual" },
      availableModels: [
        { provider: "openai", id: "gpt-5", api: "openai-responses" },
      ],
      branch: [
        {
          type: "custom",
          customType: VIRTUAL_MODEL_STATE_ENTRY,
          data: {
            provider: "latest",
            modelId: "gpt-sol",
            state: { provider: "openai", modelId: "gpt-5" },
          },
        },
      ],
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("disables fast mode for an unresolved virtual model route", async () => {
    const pi = createPi();
    const { ctx } = createContext({
      select: true,
      query: "fast mode",
      model: { provider: "latest", id: "gpt-sol", api: "pi-virtual" },
      availableModels: [
        { provider: "openai", id: "gpt-5", api: "openai-responses" },
      ],
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("supports fast mode for a dedicated Aperture OpenAI model", async () => {
    const pi = createPi();
    const { ctx } = createContext({
      select: true,
      query: "fast mode",
      model: { provider: "aperture", id: "gpt-5", api: "openai-responses" },
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
  });

  it("supports flex mode for a dedicated Aperture Neuralwatt model", async () => {
    const pi = createPi();
    const { ctx } = createContext({
      select: true,
      query: "flex mode",
      model: {
        provider: "aperture",
        id: "neuralwatt/m1",
        api: "neuralwatt",
      },
    });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/flex", {
      expandPromptTemplates: true,
    });
  });

  it("does not execute flex mode for an unsupported model", async () => {
    const pi = createPi();
    const { ctx } = createContext({ select: true, query: "flex mode" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("/flex", {
      expandPromptTemplates: true,
    });
  });

  it("does not send fast to the model when its command is unavailable", async () => {
    const pi = createPi();
    vi.mocked(pi.getCommands).mockReturnValue([]);
    const { ctx } = createContext({ select: true, query: "fast mode" });

    await pi.openShortcut("ctrl+p", ctx);

    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("/fast", {
      expandPromptTemplates: true,
    });
    expect(ctx.ui.notify).toHaveBeenCalledWith(
      "Fast mode is unavailable: /fast is not registered",
      "warning",
    );
  });

  it("shows a search-specific empty state", async () => {
    const pi = createPi();
    const { ctx, getPicker } = createContext();
    await pi.openShortcut("ctrl+p", ctx);

    const picker = getPicker();
    assert(picker);
    for (const character of "zzzzzz") picker.handleInput?.(character);

    expect(picker.render(72).join("\n")).toContain("No matching commands");
  });

  it("dispatches the internal command when opening is requested", () => {
    const pi = createPi();

    pi.events.emit(AD_PALETTE_OPEN_EVENT, undefined);

    expect(pi.sendUserMessage).toHaveBeenCalledWith("/palette", {
      expandPromptTemplates: true,
    });
  });

  it("opens with only the built-in commands", async () => {
    const pi = createPi();
    const { ctx, getPicker } = createContext();

    await pi.openShortcut("ctrl+p", ctx);

    const picker = getPicker();
    assert(picker);
    const lines = picker.render(72).join("\n");
    expect(lines).toContain("Compact session");
    expect(lines).toContain("Reload");
    expect(lines).toContain("Enable fast mode");
    expect(lines).toContain("Enable flex mode");
    expect(lines).toContain("Command palette");
    expect(pi.getCommands).not.toHaveBeenCalled();
  });
});
