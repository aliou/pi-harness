import type { AdPaletteCommand } from "@harness/events";
import { describe, expect, it, vi } from "vitest";
import { isAdPaletteCommand, PaletteRegistry } from "./registry";

function command(id = "session.compact"): AdPaletteCommand {
  return { id, title: "Compact session", execute: vi.fn() };
}

describe("PaletteRegistry", () => {
  it("keeps the first registration when ready causes a duplicate", () => {
    const registry = new PaletteRegistry();
    const first = command();
    registry.register(first);
    registry.register(command());

    expect(registry.list()).toEqual([first]);
    expect(registry.get(first.id)).toBe(first);
  });
});

describe("isAdPaletteCommand", () => {
  it("requires an identity, title, and one action", () => {
    expect(isAdPaletteCommand(command())).toBe(true);
    expect(isAdPaletteCommand({ ...command(), execute: undefined })).toBe(
      false,
    );
    expect(
      isAdPaletteCommand({
        id: "skills",
        title: "Skills",
        multiSelect: vi.fn(),
      }),
    ).toBe(true);
    expect(isAdPaletteCommand({ ...command(), multiSelect: vi.fn() })).toBe(
      false,
    );
    expect(isAdPaletteCommand({ ...command(), id: "" })).toBe(false);
    expect(isAdPaletteCommand(null)).toBe(false);
  });
});
