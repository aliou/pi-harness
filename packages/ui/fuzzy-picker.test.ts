import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { assert, describe, expect, it, vi } from "vitest";
import {
  FuzzyPicker,
  type FuzzyPickerItem,
  getFuzzyPickerOverlayOptions,
} from "./fuzzy-picker";

const theme = { fg: (_color: "accent" | "muted", text: string) => text };
const keys: Record<string, string> = {
  "\u001b": "tui.select.cancel",
  "\u001b[A": "tui.select.up",
  "\u0010": "tui.select.up",
  "\u001b[B": "tui.select.down",
  "\u000e": "tui.select.down",
  "\r": "tui.select.confirm",
};
const keybindings = {
  matches: (data: string, action: string) => keys[data] === action,
};

function createPicker(items: FuzzyPickerItem[], rows = 24) {
  const onSelect = vi.fn();
  const onCancel = vi.fn();
  const picker = new FuzzyPicker({
    title: "Commands",
    items,
    theme,
    keybindings,
    getTerminalRows: () => rows,
    onSelect,
    onCancel,
  });
  return { picker, onSelect, onCancel };
}

function click(row: number): TuiMouseEvent {
  return {
    type: "click",
    button: "left",
    x: 2,
    y: row,
    screenX: 2,
    screenY: row,
    width: 72,
    height: 12,
    shift: false,
    alt: false,
    ctrl: false,
  };
}

function plainLines(picker: FuzzyPicker, width = 72): string[] {
  return picker.render(width).map((line) => stripTerminalSequences(line));
}

describe("FuzzyPicker", () => {
  it("keeps a fixed size on large terminals", () => {
    const { picker } = createPicker([]);
    const lines = plainLines(picker);

    expect(lines).toHaveLength(12);
    expect(lines.every((line) => visibleWidth(line) === 72)).toBe(true);
    expect(lines.join("\n")).toContain("No items");
    expect(lines.findIndex((line) => line.includes("No items"))).toBe(6);
  });

  it("centers styled empty text by its visible width", () => {
    const picker = new FuzzyPicker({
      items: [],
      theme: {
        fg: (_color, text) => `\u001b[38;2;100;100;100m${text}\u001b[0m`,
      },
      keybindings,
      getTerminalRows: () => 24,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    const emptyLine = plainLines(picker).find((line) =>
      line.includes("No items"),
    );

    assert(emptyLine);
    expect(emptyLine.indexOf("No items")).toBe(32);
  });

  it("distinguishes an empty source from no filtered results", () => {
    const { picker } = createPicker([{ value: "fast", label: "Fast mode" }]);

    picker.handleInput("z");

    const lines = plainLines(picker);
    expect(lines.join("\n")).toContain("No matching items");
    expect(lines.join("\n")).not.toContain("No items");
  });

  it.each([
    { columns: 40, rows: 12, width: 36, height: 8 },
    { columns: 24, rows: 8, width: 20, height: 4 },
    { columns: 12, rows: 6, width: 8, height: 2 },
    { columns: 8, rows: 5, width: 4, height: 1 },
    { columns: 5, rows: 24, width: 1, height: 12 },
  ])("fits a $columns by $rows terminal", ({
    columns,
    rows,
    width,
    height,
  }) => {
    const options = getFuzzyPickerOverlayOptions(columns, rows);
    const { picker } = createPicker([], rows);
    const lines = plainLines(picker, width);

    expect(options.anchor).toBe("center");
    expect(options.width).toBe(width);
    expect(options.maxHeight).toBe(height);
    expect(lines).toHaveLength(height);
    expect(lines.every((line) => visibleWidth(line) === width)).toBe(true);
  });

  it("aligns descriptions in a shared column", () => {
    const { picker } = createPicker([
      { value: "compact", label: "Compact", description: "First description" },
      { value: "fast", label: "Toggle fast mode", description: "Second" },
    ]);

    const lines = plainLines(picker);
    const first = lines.find((line) => line.includes("First description"));
    const second = lines.find((line) => line.includes("Second"));

    assert(first);
    assert(second);
    expect(first.indexOf("First description")).toBe(second.indexOf("Second"));
  });

  it("filters commands and selects the visible match", () => {
    const { picker, onSelect } = createPicker([
      { value: "fast", label: "Fast mode" },
      { value: "compact", label: "Compact session" },
    ]);

    picker.handleInput("f");
    picker.handleInput("a");
    picker.handleInput("\r");

    expect(onSelect).toHaveBeenCalledWith({
      value: "fast",
      label: "Fast mode",
    });
  });

  it("navigates with ctrl+n and ctrl+p", () => {
    const { picker, onSelect } = createPicker([
      { value: "first", label: "First" },
      { value: "second", label: "Second" },
      { value: "third", label: "Third" },
    ]);

    picker.handleInput("\u000e");
    picker.handleInput("\u000e");
    picker.handleInput("\u0010");
    picker.handleInput("\r");

    expect(onSelect).toHaveBeenCalledWith({ value: "second", label: "Second" });
  });

  it("dims disabled items and ignores keyboard and mouse selection", () => {
    const { picker, onSelect } = createPicker([
      {
        value: "fast",
        label: "Enable fast mode",
        description: "Not supported by the current model",
        disabled: true,
      },
    ]);
    const styled = new FuzzyPicker({
      items: [{ value: "fast", label: "Enable fast mode", disabled: true }],
      theme: {
        fg: (color, text) =>
          color === "muted" ? `<muted>${text}</muted>` : text,
      },
      keybindings,
      getTerminalRows: () => 24,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    picker.handleInput("\r");
    picker.handleMouse(click(2));

    expect(onSelect).not.toHaveBeenCalled();
    expect(styled.render(72).join("\n")).toContain(
      "<muted>Enable fast mode</muted>",
    );
  });

  it("scrolls without changing the list height", () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      value: String(index),
      label: `Command ${index}`,
    }));
    const { picker, onSelect } = createPicker(items);
    const initialHeight = plainLines(picker).length;

    for (let index = 0; index < 12; index++) picker.handleInput("\u001b[B");
    const lines = plainLines(picker);
    picker.handleInput("\r");

    expect(lines).toHaveLength(initialHeight);
    expect(lines.join("\n")).toContain("Command 12");
    expect(onSelect).toHaveBeenCalledWith(items[12]);
  });

  it("selects a command on mouse click", () => {
    const { picker, onSelect } = createPicker([
      { value: "compact", label: "Compact session" },
      { value: "fast", label: "Toggle fast mode" },
    ]);

    const result = picker.handleMouse(click(3));

    expect(result).toEqual({ handled: true, focus: true });
    expect(onSelect).toHaveBeenCalledWith({
      value: "fast",
      label: "Toggle fast mode",
    });
  });

  it("cancels without selecting an item", () => {
    const { picker, onSelect, onCancel } = createPicker([]);
    picker.handleInput("\r");
    picker.handleInput("\u001b");

    expect(onSelect).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
  });
});

describe("FuzzyPicker multiple selection", () => {
  function createMultiplePicker(
    items: FuzzyPickerItem[],
    selectedValues: string[] = [],
  ) {
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const picker = new FuzzyPicker({
      title: "Skills",
      items,
      multiple: true,
      selectedValues,
      theme,
      keybindings,
      getTerminalRows: () => 24,
      onSelect,
      onCancel,
    });
    return { picker, onSelect, onCancel };
  }

  it("confirms multiple checked items in library order", () => {
    const { picker, onSelect } = createMultiplePicker([
      { value: "alpha", label: "alpha" },
      { value: "beta", label: "beta" },
      { value: "gamma", label: "gamma" },
    ]);

    picker.handleInput(" ");
    picker.handleInput("\u001b[B");
    picker.handleInput("\u001b[B");
    picker.handleInput(" ");
    picker.handleInput("\u0013");

    expect(onSelect).toHaveBeenCalledWith([
      { value: "alpha", label: "alpha" },
      { value: "gamma", label: "gamma" },
    ]);
    expect(plainLines(picker).join("\n")).toContain("[x] alpha");
  });

  it("keeps checks visible and selects the first unchecked match when filtering", () => {
    const { picker } = createMultiplePicker([
      { value: "alpha", label: "alpha" },
      { value: "beta", label: "beta" },
      { value: "gamma", label: "gamma" },
    ]);

    picker.handleInput(" ");
    picker.handleInput("\u001b[B");
    for (const character of "bet") picker.handleInput(character);
    const rendered = plainLines(picker).join("\n");

    expect(rendered).toContain("[x] alpha");
    expect(rendered).toContain("› [ ] beta");
    expect(rendered).not.toContain("gamma");
    expect(rendered.indexOf("[x] alpha")).toBeLessThan(
      rendered.indexOf("[ ] beta"),
    );

    for (let index = 0; index < 3; index++) picker.handleInput("\u007f");
    expect(plainLines(picker).join("\n")).toContain("[x] alpha");
  });

  it("restores initial checks and confirms an empty selection", () => {
    const { picker, onSelect } = createMultiplePicker(
      [
        { value: "alpha", label: "alpha" },
        { value: "beta", label: "beta" },
      ],
      ["alpha"],
    );

    expect(plainLines(picker).join("\n")).toContain("[x] alpha");
    picker.handleInput("\u001b[A");
    picker.handleInput(" ");
    picker.handleInput("\u0013");

    expect(onSelect).toHaveBeenCalledWith([]);
  });

  it("pins initial and toggled checks above unchecked items", () => {
    const { picker } = createMultiplePicker(
      [
        { value: "alpha", label: "alpha" },
        { value: "beta", label: "beta" },
        { value: "gamma", label: "gamma" },
      ],
      ["beta"],
    );

    let rendered = plainLines(picker).join("\n");
    expect(rendered).toContain("› [ ] alpha");
    expect(rendered.indexOf("[x] beta")).toBeLessThan(
      rendered.indexOf("[ ] alpha"),
    );

    picker.handleInput("\r");
    rendered = plainLines(picker).join("\n");
    expect(rendered).toContain("› [x] alpha");
    expect(rendered.indexOf("[x] beta")).toBeLessThan(
      rendered.indexOf("[ ] gamma"),
    );
  });

  it("toggles with enter without confirming", () => {
    const { picker, onSelect } = createMultiplePicker([
      { value: "alpha", label: "alpha" },
    ]);

    picker.handleInput("\r");

    expect(onSelect).not.toHaveBeenCalled();
    expect(plainLines(picker).join("\n")).toContain("[x] alpha");
  });

  it("toggles on mouse click without confirming", () => {
    const { picker, onSelect } = createMultiplePicker([
      { value: "alpha", label: "alpha" },
    ]);

    const result = picker.handleMouse(click(2));

    expect(result).toEqual({ handled: true, focus: true });
    expect(onSelect).not.toHaveBeenCalled();
    expect(plainLines(picker).join("\n")).toContain("› [x] alpha");
  });
});
