import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  InputEventResult,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

const resolveSessionRef = vi.hoisted(() => vi.fn());

vi.mock("@harness/session-store", () => ({
  buildSessionRefsContent: (refs: { id: string }[]) =>
    `The user referenced the following sessions:\n${refs
      .map((ref) => `  <session id="${ref.id}">`)
      .join("\n")}`,
  extractSessionIds: (text: string) =>
    [...text.matchAll(/@@([0-9a-f-]{36})/g)].flatMap((m) =>
      m[1] ? [m[1]] : [],
    ),
  messageText: (content: unknown) =>
    typeof content === "string" ? content : "",
  resolveSessionRef,
}));

const { default: sessionAutocompleteHook } = await import("./index");

type InputHandler = (
  event: InputEvent,
  ctx: ExtensionContext,
) => InputEventResult | Promise<InputEventResult>;

const UUID_A = "11111111-1111-1111-1111-111111111111";
const UUID_B = "22222222-2222-2222-2222-222222222222";

async function createHook() {
  const inputHandlers: InputHandler[] = [];
  const pi = {
    on: vi.fn((event: string, handler: unknown) => {
      if (event === "input") inputHandlers.push(handler as InputHandler);
      return () => {};
    }),
    addAutocompleteProvider: vi.fn(
      (wrap: (current: AutocompleteProvider) => AutocompleteProvider) => {
        wrap({
          getSuggestions: async () => null,
          applyCompletion: () => ({ lines: [], cursorLine: 0, cursorCol: 0 }),
        } as AutocompleteProvider);
      },
    ),
    sendMessage: vi.fn(),
  } as unknown as ExtensionAPI;

  await sessionAutocompleteHook(pi);

  const ctx = {
    sessionManager: { getSessionId: () => "current" },
    cwd: "/tmp",
    ui: { addAutocompleteProvider: vi.fn() },
  } as unknown as ExtensionContext;

  return {
    pi,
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
  };
}

describe("session autocomplete input expansion", () => {
  beforeEach(() => {
    resolveSessionRef.mockReset();
  });

  it("delivers a hidden session-ref entry for referenced sessions", async () => {
    const hook = await createHook();
    resolveSessionRef
      .mockResolvedValueOnce({
        id: UUID_A,
        name: "refactor auth",
        cwd: "/repo",
        created: "2026-01-01",
        modified: "2026-01-02",
      })
      .mockResolvedValueOnce(null);

    const result = await hook.input(`look at @@${UUID_A} and @@${UUID_B}`);

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).toHaveBeenCalledOnce();
    const message = vi.mocked(hook.pi.sendMessage).mock.calls[0]?.[0];
    assert(message);
    expect(message.customType).toBe("session-ref");
    expect(message.display).toBe(false);
    expect(message.content).toContain(UUID_A);
    expect(message.content).not.toContain(UUID_B);
    expect(message.details).toEqual({ ids: [UUID_A] });
  });

  it("keeps the @@ markers in the user message", async () => {
    const hook = await createHook();
    resolveSessionRef.mockResolvedValueOnce({
      id: UUID_A,
      name: "x",
      cwd: "/repo",
      created: "",
      modified: "",
    });

    const result = await hook.input(`compare @@${UUID_A} with now`);

    expect(result).toEqual({ action: "continue" });
  });

  it("continues without sending when nothing resolves", async () => {
    const hook = await createHook();
    resolveSessionRef.mockResolvedValue(null);

    const result = await hook.input(`look at @@${UUID_A}`);

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("continues without sending when there are no references", async () => {
    const hook = await createHook();

    const result = await hook.input("plain prompt");

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
    expect(resolveSessionRef).not.toHaveBeenCalled();
  });

  it("passes streaming behavior to delivery", async () => {
    const hook = await createHook();
    resolveSessionRef.mockResolvedValueOnce({
      id: UUID_A,
      name: "x",
      cwd: "/repo",
      created: "",
      modified: "",
    });

    await hook.input(`@@${UUID_A}`, { streamingBehavior: "followUp" });

    expect(hook.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ customType: "session-ref" }),
      { deliverAs: "followUp" },
    );
  });
});
