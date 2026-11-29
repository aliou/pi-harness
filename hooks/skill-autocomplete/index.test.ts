import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  InputEvent,
  InputEventResult,
} from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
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
  const ctx = {
    ui: { notify, addAutocompleteProvider: vi.fn() },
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
  it("keeps single inline expansion unchanged", async () => {
    const hook = await createHook();

    const result = await hook.input("use ?alpha");

    expect(result).toEqual({
      action: "transform",
      text: expect.stringContaining("alpha full body\n</skill>\n\nuse alpha"),
    });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps multiple inline expansion unchanged", async () => {
    const hook = await createHook();

    const result = await hook.input("use ?alpha and ??beta");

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

  it("deduplicates queued skills against inline expansion", async () => {
    const hook = await createHook();
    const command = hook.paletteCommands[0];
    assert(command);
    confirmSkills(command, ["alpha"]);

    const result = await hook.input("use ?alpha");

    expect(result.action).toBe("transform");
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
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
});
