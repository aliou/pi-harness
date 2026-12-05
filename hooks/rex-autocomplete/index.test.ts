import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  InputEventResult,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { assert, describe, expect, it, vi } from "vitest";

const { default: rexAutocompleteHook } = await import("./index");

type InputHandler = (
  event: InputEvent,
  ctx: ExtensionContext,
) => InputEventResult | Promise<InputEventResult>;

const SESSION_ID = "ses_1234";
const BLOCK_ID = "blk_5678";

async function createHook() {
  const env = { REX_BLOCK: "blk_default" };
  const inputHandlers: InputHandler[] = [];
  const sendMessage = vi.fn();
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
    sendMessage,
  } as unknown as ExtensionAPI;

  const previousBlock = process.env.REX_BLOCK;
  process.env.REX_BLOCK = env.REX_BLOCK;

  try {
    await rexAutocompleteHook(pi);
  } finally {
    if (previousBlock === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = previousBlock;
  }

  const ctx = {} as ExtensionContext;

  return {
    pi,
    async input(
      text: string,
      options: Partial<Pick<InputEvent, "streamingBehavior">> = {},
    ) {
      const handler = inputHandlers[0];
      assert(handler);
      return handler(
        {
          type: "input",
          text,
          source: "interactive",
          streamingBehavior: options.streamingBehavior,
        },
        ctx,
      );
    },
  };
}

describe("rex autocomplete input guidance", () => {
  it("delivers a hidden rex-ref entry for referenced sessions and blocks", async () => {
    const hook = await createHook();

    const result = await hook.input(
      `watch @rex:session:${SESSION_ID} and @rex:block:${BLOCK_ID}`,
    );

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).toHaveBeenCalledOnce();
    const message = vi.mocked(hook.pi.sendMessage).mock.calls[0]?.[0];
    assert(message);
    expect(message.customType).toBe("rex-ref");
    expect(message.display).toBe(false);
    expect(message.content).toContain(SESSION_ID);
    expect(message.content).toContain(BLOCK_ID);
    expect(message.details).toEqual({
      refs: [
        { kind: "session", id: SESSION_ID },
        { kind: "block", id: BLOCK_ID },
      ],
    });
  });

  it("keeps the @rex: markers in the user message", async () => {
    const hook = await createHook();

    const result = await hook.input(`watch @rex:session:${SESSION_ID}`);

    expect(result).toEqual({ action: "continue" });
  });

  it("continues without sending when there are no references", async () => {
    const hook = await createHook();

    const result = await hook.input("plain prompt with an @mention");

    expect(result).toEqual({ action: "continue" });
    expect(hook.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("passes streaming behavior to delivery", async () => {
    const hook = await createHook();

    await hook.input(`@rex:block:${BLOCK_ID}`, {
      streamingBehavior: "followUp",
    });

    expect(hook.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ customType: "rex-ref" }),
      { deliverAs: "followUp" },
    );
  });
});
