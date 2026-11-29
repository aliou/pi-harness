import type { AdPaletteCommand } from "@harness/events";

export class PaletteRegistry {
  private readonly commands = new Map<string, AdPaletteCommand>();

  register(command: AdPaletteCommand): void {
    if (this.commands.has(command.id)) return;
    this.commands.set(command.id, command);
  }

  list(): AdPaletteCommand[] {
    return [...this.commands.values()];
  }

  get(id: string): AdPaletteCommand | undefined {
    return this.commands.get(id);
  }
}

export function isAdPaletteCommand(value: unknown): value is AdPaletteCommand {
  if (typeof value !== "object" || value === null) return false;
  const command = value as Partial<AdPaletteCommand>;
  return (
    typeof command.id === "string" &&
    command.id.length > 0 &&
    typeof command.title === "string" &&
    command.title.length > 0 &&
    (command.description === undefined ||
      typeof command.description === "string") &&
    (command.keywords === undefined ||
      (Array.isArray(command.keywords) &&
        command.keywords.every((keyword) => typeof keyword === "string"))) &&
    (typeof command.execute === "function") !==
      (typeof command.multiSelect === "function")
  );
}
