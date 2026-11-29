import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import {
  AD_PALETTE_OPEN_EVENT,
  AD_PALETTE_READY_EVENT,
  AD_PALETTE_REGISTER_EVENT,
  type AdPaletteCommand,
  FAST_STATUS_REQUEST_EVENT,
  type FastStatus,
  FLEX_STATUS_REQUEST_EVENT,
  type FlexStatus,
} from "@harness/events";
import { isVirtualModel, resolveEffectiveModel } from "@harness/models";
import { FuzzyPicker, getFuzzyPickerOverlayOptions } from "@harness/ui";
import { isAdPaletteCommand, PaletteRegistry } from "./registry";

function executeSlashCommand(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  name: string,
  title: string,
): void {
  const available = pi
    .getCommands()
    .some((command) => command.source === "extension" && command.name === name);
  if (!available) {
    ctx.ui.notify(
      `${title} is unavailable: /${name} is not registered`,
      "warning",
    );
    return;
  }
  pi.sendUserMessage(`/${name}`, { expandPromptTemplates: true });
}

function supportsFastModel(ctx: ExtensionCommandContext): boolean {
  const model = resolveEffectiveModel(
    ctx.model,
    ctx.sessionManager.getBranch(),
    ctx.modelRegistry.getAvailable(),
  );
  if (!model) return false;
  if (
    model.provider === "synthetic" ||
    (model.provider === "aperture" && model.id.startsWith("synthetic/"))
  ) {
    return model.provider !== "aperture" || isVirtualModel(ctx.model);
  }
  const dedicated = model.provider === "aperture";
  if (
    (model.provider === "anthropic" || dedicated) &&
    model.api === "anthropic-messages" &&
    /(^|\/)claude-(opus-5|fable-5-2)(-|$)/.test(model.id)
  ) {
    return true;
  }
  if (!/(^|\/)gpt-[56]\b/.test(model.id)) return false;
  return (
    ((model.provider === "openai" || dedicated) &&
      model.api === "openai-responses") ||
    ((model.provider === "openai-codex" || dedicated) &&
      model.api === "openai-codex-responses")
  );
}

function supportsFlexModel(ctx: ExtensionCommandContext): boolean {
  const model = resolveEffectiveModel(
    ctx.model,
    ctx.sessionManager.getBranch(),
    ctx.modelRegistry.getAvailable(),
  );
  return (
    model?.provider === "neuralwatt" ||
    (model?.provider === "aperture" && model.id.startsWith("neuralwatt/"))
  );
}

function getCommandView(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  command: AdPaletteCommand,
) {
  if (command.id !== "model.fast" && command.id !== "model.flex") {
    return { ...command, disabled: false };
  }

  const fast = command.id === "model.fast";
  let status: FastStatus | FlexStatus = { enabled: false, pending: false };
  pi.events.emit(fast ? FAST_STATUS_REQUEST_EVENT : FLEX_STATUS_REQUEST_EVENT, {
    reply: (current: FastStatus | FlexStatus) => {
      status = current;
    },
  });
  const supported = fast ? supportsFastModel(ctx) : supportsFlexModel(ctx);
  const title = `${status.enabled || status.pending ? "Disable" : "Enable"} ${fast ? "fast" : "flex"} mode`;
  return {
    ...command,
    title,
    description: status.pending
      ? "Pending model routing"
      : status.enabled
        ? "Enabled"
        : "Disabled",
    disabled: !supported,
  };
}

async function openPalette(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  registry: PaletteRegistry,
): Promise<void> {
  let tui: TUI;
  const selected = await ctx.ui.custom<AdPaletteCommand | undefined>(
    (currentTui, theme, keybindings, done) => {
      tui = currentTui;
      let picker: FuzzyPicker;

      const createCommandPicker = (): FuzzyPicker =>
        new FuzzyPicker({
          title: "Command palette",
          items: registry.list().map((command) => {
            const view = getCommandView(pi, ctx, command);
            return {
              value: command.id,
              label: view.title,
              description: view.description,
              keywords: command.keywords,
              disabled: view.disabled,
            };
          }),
          emptyText: "No commands registered",
          noResultsText: "No matching commands",
          theme,
          keybindings,
          getTerminalRows: () => tui.terminal.rows,
          onSelect: (item) => {
            const command = registry.get(item.value);
            if (!command || getCommandView(pi, ctx, command).disabled) return;
            if (!command.multiSelect) {
              done(command);
              return;
            }
            const selection = command.multiSelect(ctx);
            picker = new FuzzyPicker({
              title: "Command palette",
              items: selection.items,
              multiple: true,
              selectedValues: selection.selectedValues,
              emptyText: "No items available",
              noResultsText: "No matching items",
              theme,
              keybindings,
              getTerminalRows: () => tui.terminal.rows,
              onSelect: (items) => {
                selection.onConfirm(items.map((selected) => selected.value));
                done(undefined);
              },
              onCancel: () => {
                picker = createCommandPicker();
                currentTui.requestRender();
              },
            });
            currentTui.requestRender();
          },
          onCancel: () => done(undefined),
        });

      picker = createCommandPicker();
      return {
        render: (width: number) => picker.render(width),
        handleInput: (data: string) => picker.handleInput(data),
        handleMouse: (event: TuiMouseEvent) => picker.handleMouse(event),
        invalidate: () => picker.invalidate(),
      };
    },
    {
      overlay: true,
      overlayOptions: () =>
        getFuzzyPickerOverlayOptions(tui.terminal.columns, tui.terminal.rows),
    },
  );

  if (selected && !getCommandView(pi, ctx, selected).disabled) {
    await selected.execute?.(ctx);
  }
}

export default function paletteHook(pi: ExtensionAPI): void {
  const registry = new PaletteRegistry();
  registry.register({
    id: "session.compact",
    title: "Compact session",
    description: "Summarize the current session context",
    keywords: ["compaction", "context"],
    execute: (ctx) => {
      ctx.compact({
        onComplete: () => ctx.ui.notify("Compaction completed", "info"),
        onError: (error) =>
          ctx.ui.notify(`Compaction failed: ${error.message}`, "error"),
      });
    },
  });
  registry.register({
    id: "session.reload",
    title: "Reload",
    description: "Reload extensions, skills, prompts, and themes",
    keywords: ["refresh", "restart"],
    execute: (ctx) => ctx.reload(),
  });
  registry.register({
    id: "model.fast",
    title: "Toggle fast mode",
    description: "Toggle fast mode for supported models",
    keywords: ["speed", "provider", "toggle"],
    execute: (ctx) => executeSlashCommand(pi, ctx, "fast", "Fast mode"),
  });
  registry.register({
    id: "model.flex",
    title: "Toggle flex mode",
    description: "Toggle flex mode for supported models",
    keywords: ["neuralwatt", "provider", "toggle"],
    execute: (ctx) => executeSlashCommand(pi, ctx, "flex", "Flex mode"),
  });

  pi.events.on(AD_PALETTE_REGISTER_EVENT, (data: unknown) => {
    if (!isAdPaletteCommand(data)) return;
    registry.register(data);
  });

  pi.registerCommand("palette", {
    description: "Open command palette",
    handler: async (_args, ctx) => {
      await openPalette(pi, ctx, registry);
    },
  });

  const requestOpen = () => {
    pi.sendUserMessage("/palette", { expandPromptTemplates: true });
  };
  pi.events.on(AD_PALETTE_OPEN_EVENT, requestOpen);
  pi.registerShortcut("ctrl+p", {
    description: "Open command palette",
    handler: requestOpen,
  });

  pi.events.emit(AD_PALETTE_READY_EVENT, undefined);
}
