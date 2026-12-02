import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  InputEvent,
  InputEventResult,
} from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import {
  AD_PALETTE_REGISTER_EVENT,
  type AdPaletteCommand,
} from "@harness/events";
import { fs } from "memfs";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import skillAutocompleteHook from "./index";

const { mkdirSync, writeFileSync } = fs;

type InputHandler = (
  event: InputEvent,
  ctx: ExtensionContext,
) => InputEventResult | Promise<InputEventResult>;

function writeSkill(name: string): void {
  mkdirSync(`/skills/${name}`, { recursive: true });
  writeFileSync(
    `/skills/${name}/SKILL.md`,
    `---\nname: ${name}\ndescription: ${name} description\n---\n\n${name} full body`,
  );
}

async function createHook() {
  mkdirSync("/agent/settings", { recursive: true });
  writeFileSync(
    "/agent/settings/completion.json",
    JSON.stringify({ skillsRoots: [{ path: "/skills", label: "test" }] }),
  );
  for (const name of ["alpha", "beta", "gamma"]) writeSkill(name);

  const events = createEventBus();
  const inputHandlers: InputHandler[] = [];
  let autocompleteProvider: AutocompleteProvider | undefined;
  let sessionStart: ((ctx: ExtensionContext) => Promise<void>) | undefined;
  const paletteCommands: AdPaletteCommand[] = [];
  events.on(AD_PALETTE_REGISTER_EVENT, (command: unknown) => {
    paletteCommands.push(command as AdPaletteCommand);
  });

  const pi = {
    events,
    on: vi.fn((event: string, handler: unknown) => {
      if (event === "input") inputHandlers.push(handler as InputHandler);
      if (event === "session_start") {
        sessionStart = async (ctx: ExtensionContext) => {
          await (
            handler as (event: unknown, ctx: ExtensionContext) => Promise<void>
          )({}, ctx);
        };
      }
      return () => {};
    }),
    registerMessageRenderer: vi.fn(),
    addAutocompleteProvider: vi.fn(),
    sendMessage: vi.fn(),
  } as unknown as ExtensionAPI;

  await skillAutocompleteHook(pi);
  const notify = vi.fn();
  const addAutocompleteProvider = vi.fn(
    (wrap: (current: AutocompleteProvider) => AutocompleteProvider) => {
      autocompleteProvider = wrap({
        getSuggestions: async () => null,
        applyCompletion: () => ({ lines: [], cursorLine: 0, cursorCol: 0 }),
      } as AutocompleteProvider);
    },
  );
  const ctx = {
    ui: { notify, addAutocompleteProvider },
  } as unknown as ExtensionContext;
  assert(sessionStart);
  await sessionStart(ctx);

  return {
    pi,
    paletteCommands,
    notify,
    async input(
      text: string,
      options: Partial<Pick<InputEvent, "source" | "streamingBehavior">> = {},
    ) {
      const handler = inputHandlers[0];
      assert(handler);
      return handler(
        {
          type: "input",
          text,
          source: options.source ?? "interactive",
          streamingBehavior: options.streamingBehavior,
        },
        ctx,
      );
    },
    complete(text: string, prefix: string, value: string) {
      assert(autocompleteProvider);
      return autocompleteProvider.applyCompletion(
        [text],
        0,
        text.length,
        { value, label: value },
        prefix,
      );
    },
    async startSession() {
      assert(sessionStart);
      await sessionStart(ctx);
    },
  };
}

function confirmSkills(command: AdPaletteCommand, values: string[]): void {
  assert(command.multiSelect);
  const ctx = {
    ui: { notify: vi.fn() },
  } as unknown as ExtensionCommandContext;
  command.multiSelect(ctx).onConfirm(values);
}

beforeEach(() => {
  vi.stubEnv("PI_CODING_AGENT_DIR", "/agent");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("skill autocomplete input", () => {
  it("registers a palette command that matches skills", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands.find(
      (candidate) => candidate.id === "skills.relevance",
    );

    expect(command?.title).toBe("Select skills to inject");
    expect(command?.keywords).toContain("skills");
  });

  it("injects a double-question-mark reference on submission", async () => {
    const hook = await createHook();

    const result = await hook.input("use ??alpha");

    expect(result).toEqual({
      action: "transform",
      text: expect.stringContaining("alpha full body\n</skill>\n\nuse alpha"),
    });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("expands a manually typed triple-question-mark reference", async () => {
    const hook = await createHook();

    const result = await hook.input("read ???alpha");

    expect(result).toEqual({
      action: "transform",
      text: "read /skills/alpha/",
    });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("injects multiple double-question-mark references", async () => {
    const hook = await createHook();

    const result = await hook.input("use ??alpha and ??beta");

    expect(result).toEqual({
      action: "transform",
      text: "use alpha and beta",
    });
    expect(hook.pi.sendMessage).toHaveBeenCalledTimes(2);
    expect(hook.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ customType: "skill-invocation" }),
      undefined,
    );
  });

  it("continues unchanged without references or queued hints", async () => {
    const hook = await createHook();

    const result = await hook.input("plain prompt");

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("delivers every queued skill once without its body", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands.find(
      (candidate) => candidate.id === "skills.relevance",
    );
    assert(command);
    confirmSkills(command, ["alpha", "gamma"]);

    const result = await hook.input("review this");

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(hook.pi.sendMessage).mock.calls) {
      const message = call[0];
      assert(message);
      expect(message.customType).toBe("skill-hint");
      expect(message.display).toBe(false);
      expect(message.content).toContain("/SKILL.md");
      expect(message.content).not.toContain("full body");
    }

    await hook.input("next prompt");
    expect(hook.pi.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("deduplicates palette and inline hints", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands[0];
    assert(command);
    confirmSkills(command, ["alpha"]);

    const result = await hook.input("use ?alpha");

    expect(result).toEqual({ action: "transform", text: "use " });
    expect(hook.pi.sendMessage).toHaveBeenCalledOnce();
  });

  it("does not consume queued hints for extension input", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands[0];
    assert(command);
    confirmSkills(command, ["alpha"]);

    await hook.input("programmatic", { source: "extension" });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();

    await hook.input("interactive");
    expect(hook.pi.sendMessage).toHaveBeenCalledOnce();
  });

  it("passes streaming behavior to hint delivery", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands[0];
    assert(command);
    confirmSkills(command, ["alpha"]);

    await hook.input("follow up", { streamingBehavior: "followUp" });

    expect(hook.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ customType: "skill-hint" }),
      { deliverAs: "followUp" },
    );
  });

  it("clears queued hints when a session starts", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands[0];
    assert(command);
    confirmSkills(command, ["alpha"]);

    await hook.startSession();
    await hook.input("new session");

    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("queues a hidden hint and removes a single-question-mark token", async () => {
    const hook = await createHook();
    const completion = hook.complete("review ?alp", "?alp", "alpha");

    expect(completion.lines).toEqual(["review ?alpha "]);
    const result = await hook.input(completion.lines[0] ?? "");

    expect(result).toEqual({ action: "transform", text: "review " });
    expect(hook.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: "skill-hint",
        display: false,
        content: expect.not.stringContaining("alpha full body"),
      }),
      undefined,
    );
  });

  it("injects a full skill and removes a double-question-mark token", async () => {
    const hook = await createHook();
    const completion = hook.complete("review ??alp", "??alp", "alpha");

    expect(completion.lines).toEqual(["review ??alpha "]);
    const result = await hook.input(completion.lines[0] ?? "");

    expect(result).toEqual({
      action: "transform",
      text: expect.stringContaining(
        "alpha full body\n</skill>\n\nreview alpha",
      ),
    });
    expect(result).not.toEqual({
      action: "transform",
      text: expect.stringContaining("??alp"),
    });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("delivers multiple injections with streaming behavior", async () => {
    const hook = await createHook();

    const result = await hook.input("review ??alpha and ??beta", {
      streamingBehavior: "followUp",
    });

    expect(result).toEqual({
      action: "transform",
      text: "review alpha and beta",
    });
    expect(hook.pi.sendMessage).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(hook.pi.sendMessage).mock.calls) {
      expect(call[0]).toEqual(
        expect.objectContaining({
          customType: "skill-invocation",
          display: true,
          content: expect.stringContaining("full body"),
        }),
      );
      expect(call[1]).toEqual({ deliverAs: "followUp" });
    }
  });

  it("deduplicates a hint against full injection of the same skill", async () => {
    const hook = await createHook();

    const result = await hook.input("review ??alpha and ?alpha");

    expect(result).toEqual({
      action: "transform",
      text: expect.stringContaining("alpha full body"),
    });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });
});
