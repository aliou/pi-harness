import { Panel } from "@aliou/pi-utils-ui";
import type {
  Component,
  OverlayOptions,
  TuiMouseEvent,
  TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
  fuzzyFilter,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

export interface FuzzyPickerItem {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
  disabled?: boolean;
}

export interface FuzzyPickerTheme {
  fg(color: "accent" | "muted", text: string): string;
}

export interface FuzzyPickerKeybindings {
  matches(data: string, action: string): boolean;
}

interface FuzzyPickerBaseOptions {
  title?: string;
  items: FuzzyPickerItem[];
  theme: FuzzyPickerTheme;
  keybindings: FuzzyPickerKeybindings;
  getTerminalRows: () => number;
  emptyText?: string;
  noResultsText?: string;
  onCancel: () => void;
}

interface SingleFuzzyPickerOptions extends FuzzyPickerBaseOptions {
  multiple?: false;
  onSelect: (item: FuzzyPickerItem) => void;
}

interface MultipleFuzzyPickerOptions extends FuzzyPickerBaseOptions {
  multiple: true;
  selectedValues?: readonly string[];
  onSelect: (items: FuzzyPickerItem[]) => void;
}

type FuzzyPickerOptions = SingleFuzzyPickerOptions | MultipleFuzzyPickerOptions;

const WIDTH = 72;
const HEIGHT = 12;
const TERMINAL_MARGIN = 4;

function getHeight(rows: number): number {
  return Math.min(HEIGHT, Math.max(1, rows - TERMINAL_MARGIN));
}

export function getFuzzyPickerOverlayOptions(
  columns: number,
  rows: number,
): OverlayOptions {
  return {
    anchor: "center",
    width: Math.min(WIDTH, Math.max(1, columns - TERMINAL_MARGIN)),
    maxHeight: getHeight(rows),
    margin: 1,
  };
}

export class FuzzyPicker implements Component {
  private readonly input = new Input({ prompt: "› " });
  private filteredItems: FuzzyPickerItem[];
  private selectedIndex = 0;
  private readonly selectedValues: Set<string>;

  constructor(private readonly options: FuzzyPickerOptions) {
    this.filteredItems = options.items;
    this.selectedValues = new Set(
      options.multiple ? options.selectedValues : [],
    );
    this.updateFilter();
  }

  handleInput(data: string): void {
    const { keybindings } = this.options;
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.options.onCancel();
      return;
    }
    if (
      matchesKey(data, "ctrl+p") ||
      keybindings.matches(data, "tui.select.up")
    ) {
      this.moveSelection(-1);
      return;
    }
    if (
      matchesKey(data, "ctrl+n") ||
      keybindings.matches(data, "tui.select.down")
    ) {
      this.moveSelection(1);
      return;
    }
    if (this.options.multiple && matchesKey(data, "ctrl+s")) {
      this.options.onSelect(
        this.options.items.filter((item) =>
          this.selectedValues.has(item.value),
        ),
      );
      return;
    }
    if (keybindings.matches(data, "tui.select.confirm")) {
      const item = this.filteredItems[this.selectedIndex];
      if (this.options.multiple) {
        if (item) this.toggleItem(item);
        return;
      }
      if (item && !item.disabled) this.options.onSelect(item);
      return;
    }
    if (this.options.multiple && data === " ") {
      const item = this.filteredItems[this.selectedIndex];
      if (item) this.toggleItem(item);
      return;
    }

    this.input.handleInput(data);
    this.updateFilter();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel" && event.wheelDelta !== 0) {
      this.moveSelection((event.wheelDelta ?? 0) < 0 ? -1 : 1);
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;

    const height = getHeight(this.options.getTerminalRows());
    const showInput = height >= 3;
    const listRows = this.getListRows(height, showInput);
    const listStartRow = 1 + (showInput ? 1 : 0);
    const row = event.y - listStartRow;
    if (row < 0 || row >= listRows) return undefined;

    const index = this.getListStart(listRows) + row;
    const item = this.filteredItems[index];
    if (!item) return undefined;
    this.selectedIndex = index;
    if (this.options.multiple) {
      this.toggleItem(item);
    } else if (!item.disabled) {
      this.options.onSelect(item);
    }
    return { handled: true, focus: true };
  }

  render(width: number): string[] {
    const { theme, title } = this.options;
    const height = getHeight(this.options.getTerminalRows());
    const showInput = height >= 3;
    const listRows = this.getListRows(height, showInput);
    const body = new PickerBody(this, listRows, showInput);
    if (width === 1) {
      return Array.from({ length: height }, () => theme.fg("muted", "│"));
    }
    if (height === 1) {
      return [theme.fg("muted", "─".repeat(width))];
    }
    return new Panel({
      title: title ? truncateToWidth(title, Math.max(0, width - 4)) : undefined,
      titleStyle: (text) => theme.fg("accent", text),
      borderStyle: (text) => theme.fg("muted", text),
      border: "round",
      padding: 0,
      body,
    }).render(width);
  }

  invalidate(): void {
    this.input.invalidate();
  }

  renderBody(width: number, listRows: number, showInput: boolean): string[] {
    const input = showInput ? (this.input.render(width)[0] ?? "") : undefined;
    const lines = [
      ...(input === undefined ? [] : [input]),
      ...this.renderList(width, listRows),
    ];
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderList(width: number, listRows: number): string[] {
    if (this.filteredItems.length === 0) {
      const hasQuery = this.input.getValue().trim().length > 0;
      const title = hasQuery
        ? (this.options.noResultsText ?? "No matching items")
        : (this.options.emptyText ?? "No items");
      const styledTitle = this.options.theme.fg("muted", title);
      const leftPadding = Math.floor(
        Math.max(0, width - visibleWidth(styledTitle)) / 2,
      );
      const empty = truncateToWidth(
        " ".repeat(leftPadding) + styledTitle,
        width,
        "",
        true,
      );
      const emptyRow = Math.floor(listRows / 2);
      return Array.from({ length: listRows }, (_, index) =>
        index === emptyRow ? empty : "",
      );
    }

    const start = this.getListStart(listRows);
    const longestLabel = Math.max(
      0,
      ...this.options.items.map((item) => visibleWidth(item.label)),
    );
    const checkboxWidth = this.options.multiple ? 4 : 0;
    const labelWidth = Math.min(
      longestLabel,
      Math.max(0, width - 4 - checkboxWidth),
    );

    return Array.from({ length: listRows }, (_, row) => {
      const index = start + row;
      const item = this.filteredItems[index];
      if (!item) return "";
      const selected = index === this.selectedIndex;
      const marker = selected ? "› " : "  ";
      const checkbox = this.options.multiple
        ? this.selectedValues.has(item.value)
          ? "[x] "
          : "[ ] "
        : "";
      const plainLabel = truncateToWidth(item.label, labelWidth);
      const padding = " ".repeat(
        Math.max(0, labelWidth - visibleWidth(plainLabel)),
      );
      const label = item.disabled
        ? this.options.theme.fg("muted", plainLabel)
        : selected
          ? this.options.theme.fg("accent", plainLabel)
          : plainLabel;
      const description = item.description
        ? this.options.theme.fg("muted", `  ${item.description}`)
        : "";
      const line = truncateToWidth(
        `${marker}${checkbox}${label}${padding}${description}`,
        width,
      );
      return line + " ".repeat(Math.max(0, width - visibleWidth(line)));
    });
  }

  private getListRows(height: number, showInput: boolean): number {
    const chromeHeight = 2 + (showInput ? 1 : 0);
    return Math.max(0, height - chromeHeight);
  }

  private getListStart(listRows: number): number {
    return Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(listRows / 2),
        this.filteredItems.length - listRows,
      ),
    );
  }

  private moveSelection(delta: number): void {
    if (this.filteredItems.length === 0) return;
    this.selectedIndex =
      (this.selectedIndex + delta + this.filteredItems.length) %
      this.filteredItems.length;
  }

  private toggleItem(item: FuzzyPickerItem): void {
    if (item.disabled) return;
    if (this.selectedValues.has(item.value)) {
      this.selectedValues.delete(item.value);
    } else {
      this.selectedValues.add(item.value);
    }
    this.updateFilter();
    const itemIndex = this.filteredItems.findIndex(
      (candidate) => candidate.value === item.value,
    );
    if (itemIndex >= 0) this.selectedIndex = itemIndex;
  }

  private updateFilter(): void {
    const query = this.input.getValue().trim();
    const matches = query
      ? fuzzyFilter(this.options.items, query, (item) =>
          [item.label, item.description, ...(item.keywords ?? [])]
            .filter(Boolean)
            .join(" "),
        )
      : this.options.items;
    this.filteredItems = this.options.multiple
      ? [
          ...this.options.items.filter((item) =>
            this.selectedValues.has(item.value),
          ),
          ...matches.filter((item) => !this.selectedValues.has(item.value)),
        ]
      : matches;
    this.selectedIndex = this.options.multiple
      ? this.filteredItems.findIndex(
          (item) => !this.selectedValues.has(item.value),
        )
      : 0;
    if (this.selectedIndex < 0) this.selectedIndex = 0;
  }
}

class PickerBody implements Component {
  constructor(
    private readonly picker: FuzzyPicker,
    private readonly listRows: number,
    private readonly showInput: boolean,
  ) {}

  render(width: number): string[] {
    return this.picker.renderBody(width, this.listRows, this.showInput);
  }

  invalidate(): void {
    this.picker.invalidate();
  }
}
