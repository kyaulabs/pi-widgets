import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

// Explicit support from OpenAI's Fast pricing tables (general and specialized models).
// https://developers.openai.com/api/docs/pricing — retain the existing gpt-5.6 alias.
const SUPPORTED_MODELS = new Set([
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.3-codex",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-5",
  "gpt-5-mini",
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4.1-nano",
  "gpt-4o",
  "gpt-4o-2024-05-13",
  "gpt-4o-mini",
  "o3",
  "o4-mini",
]);
// The API lists these configurations separately. Codex does not advertise them.
const API_FAST_MODELS = new Set([
  "gpt-6.3-astra-healthcare",
  "gpt-6.2-astra-healthcare",
  "gpt-6.2-sol-healthcare",
  "gpt-6.1-sol-healthcare",
  "gpt-6.1-terra-healthcare",
  "gpt-6-astra-healthcare",
  "gpt-6-luna-healthcare",
]);
const ULTRAFAST_MODELS = new Set([
  "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-astra", "gpt-6.1-sol", "gpt-5.6-sol",
]);
// Flex has its own availability list; Fast support does not imply Flex support.
const FLEX_MODELS = new Set([
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.4-pro",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano",
  "o3",
  "o4-mini",
]);

const CONFIG_FIELD = "pi-gpt-fast-mode";
const DEFAULT_SHORTCUT = "ctrl+alt+m";
const STATUS_KEY = "gpt-fast-mode";
const STATUS_TEXT = { fast: " Fast", ultrafast: "⚡\uFE0E Ultrafast", flex: "󰿗 Flex" };
const RESERVED_SHORTCUTS = new Set(["ctrl+m", "enter", "return"]);

type SpeedMode = "fast" | "ultrafast" | "flex";
const SERVICE_TIERS = { fast: "priority", ultrafast: "ultrafast", flex: "flex" } as const;
const CODEX_ROUTING_HINT = "x-codex-routing-hint";
type PiModel = { provider?: string; id?: string };
type JsonObject = Record<string, unknown>;

function modeLabel(mode: SpeedMode): string {
  return mode === "ultrafast" ? "Ultrafast" : mode === "flex" ? "Flex" : "Fast";
}

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject : undefined;
}

function modelKey(model: PiModel): string {
  return `${model.provider}/${model.id}`;
}

function isSupportedModel(model: PiModel | undefined, mode: SpeedMode): boolean {
  if (!model?.id || (model.provider !== "openai" && model.provider !== "openai-codex")) return false;
  if (mode === "ultrafast") return ULTRAFAST_MODELS.has(model.id);
  if (mode === "flex") return FLEX_MODELS.has(model.id);
  return SUPPORTED_MODELS.has(model.id) ||
    (model.provider === "openai" && API_FAST_MODELS.has(model.id));
}

function expandHome(input: string, home: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/")) return join(home, input.slice(2));
  return input;
}

function resolvePiFilePath(fileName: string): string {
  const home = homedir();
  const piDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (piDir) return join(resolve(expandHome(piDir, home)), fileName);

  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim()
    ? resolve(expandHome(process.env.XDG_CONFIG_HOME, home))
    : join(home, ".config");
  const candidates = [
    join(xdgConfigHome, "pi", "agent", fileName),
    join(xdgConfigHome, "pi", fileName),
  ];

  return candidates.find(existsSync) ?? join(home, ".pi", "agent", fileName);
}

function readJson(path: string): JsonObject | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : undefined;
  } catch {
    return undefined;
  }
}

function loadDefaultEnabled(): boolean {
  const config = readJson(resolvePiFilePath("settings.json"))?.[CONFIG_FIELD];
  return Boolean(
    config &&
      typeof config === "object" &&
      !Array.isArray(config) &&
      (config as { enabled?: unknown }).enabled === true,
  );
}

function normalizeShortcuts(value: unknown): string[] {
  if (value === false || value === null) return [];
  const isArray = Array.isArray(value);
  const values = isArray ? value : [value];
  const shortcuts = values
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item) => !RESERVED_SHORTCUTS.has(item.toLowerCase()));
  return isArray || shortcuts.length > 0 ? shortcuts : [DEFAULT_SHORTCUT];
}

function loadShortcuts(): string[] {
  const config = readJson(resolvePiFilePath("keybindings.json"));
  return config ? normalizeShortcuts(config[CONFIG_FIELD]) : [DEFAULT_SHORTCUT];
}

export default function gptFastModeStatus(pi: ExtensionAPI): void {
  let mode: SpeedMode | undefined = loadDefaultEnabled() ? "fast" : undefined;
  let lastRequest: { model: string; mode: SpeedMode; tier?: string } | undefined;

  function matchingRequest(ctx: ExtensionContext) {
    return ctx.model && lastRequest?.model === modelKey(ctx.model) && lastRequest.mode === mode
      ? lastRequest : undefined;
  }

  function updateStatus(ctx: ExtensionContext): void {
    if (!mode) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    // Codex OAuth response tiers are not an authoritative routing confirmation.
    // https://github.com/openai/codex/issues/14204#issuecomment-4033184620
    const tier = ctx.model?.provider === "openai-codex" ? undefined : matchingRequest(ctx)?.tier;
    const suffix = !isSupportedModel(ctx.model, mode) ? " (unsupported)"
      : !tier || tier === SERVICE_TIERS[mode] || (mode === "fast" && tier === "fast")
        ? "" : ` → ${tier}`;
    const status = STATUS_TEXT[mode] + suffix;
    ctx.ui.setStatus(
      STATUS_KEY,
      mode === "ultrafast"
        // Fixed purple; text presentation keeps the lightning glyph from becoming a yellow emoji.
        ? `\u001b[38;5;141m${status}\u001b[39m`
        : ctx.ui.theme.fg(mode === "flex" ? "success" : "warning", status),
    );
  }

  function toggle(ctx: ExtensionContext, requested: SpeedMode): void {
    mode = mode === requested ? undefined : requested;
    lastRequest = undefined;
    updateStatus(ctx);
    const label = modeLabel(requested);
    if (!mode) {
      ctx.ui.notify(`GPT ${label} mode disabled.`);
    } else if (isSupportedModel(ctx.model, mode)) {
      ctx.ui.notify(`GPT ${label} mode enabled (service_tier: ${SERVICE_TIERS[mode]}).`);
    } else {
      const model = ctx.model ? modelKey(ctx.model) : "unknown model";
      ctx.ui.notify(`GPT ${label} mode enabled, but ${model} is not supported.`, "warning");
    }
  }

  pi.registerCommand("fast", {
    description: "Toggle GPT Fast mode; /fast status shows requested and reported service tiers",
    handler: async (args, ctx) => {
      if (args.trim().toLowerCase() === "status") {
        const model = ctx.model ? modelKey(ctx.model) : "unknown model";
        const request = matchingRequest(ctx);
        let status = "Requested service_tier: off.";
        if (request) {
          status = `Requested service_tier: ${SERVICE_TIERS[request.mode]}.`;
        } else if (mode) {
          status = isSupportedModel(ctx.model, mode)
            ? `${modeLabel(mode)} selected. No matching request yet.`
            : `${modeLabel(mode)} unsupported. No service_tier added.`;
        }
        let note = "";
        if (ctx.model?.provider === "openai-codex" && request?.tier) {
          note = request.mode === "fast" && request.tier === "default"
            ? " Codex can report default even when Fast is active."
            : " Codex response metadata does not confirm the applied tier.";
        }
        ctx.ui.notify(`Model: ${model}. ${status} ` +
          `Last reported service_tier: ${request?.tier ?? "unconfirmed"}.${note}`);
        return;
      }
      toggle(ctx, "fast");
    },
  });
  pi.registerCommand("ultrafast", {
    description: "Toggle GPT Ultrafast mode (service_tier: ultrafast)",
    handler: async (_args, ctx) => toggle(ctx, "ultrafast"),
  });
  pi.registerCommand("flex", {
    description: "Toggle GPT Flex mode (service_tier: flex)",
    handler: async (_args, ctx) => toggle(ctx, "flex"),
  });

  for (const shortcut of loadShortcuts()) {
    pi.registerShortcut(shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], {
      description: "Toggle GPT Fast mode",
      handler: async (ctx) => toggle(ctx, "fast"),
    });
  }

  pi.on("session_start", (_event, ctx) => {
    mode = loadDefaultEnabled() ? "fast" : undefined;
    lastRequest = undefined;
    updateStatus(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    lastRequest = undefined;
    updateStatus(ctx);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    lastRequest = undefined;
    ctx.ui.setStatus(STATUS_KEY, undefined);
  });

  // Match the Codex client's HTTP and WebSocket handshake hint. The per-turn
  // payload below is still necessary on reused sockets. https://github.com/openai/codex/pull/37345
  pi.on("before_provider_headers", (event, ctx) => {
    const model = ctx.model;
    if (mode !== "fast" || model?.provider !== "openai-codex" ||
        model.api !== "openai-codex-responses" || !isSupportedModel(model, mode) ||
        !/^https:\/\/chatgpt\.com\/backend-api(?:\/codex(?:\/responses)?)?\/?$/.test(model.baseUrl) ||
        !ctx.modelRegistry.isUsingOAuth(model)) return;
    if (Object.keys(event.headers).some((key) => key.toLowerCase() === CODEX_ROUTING_HINT)) return;
    event.headers[CODEX_ROUTING_HINT] = `model=${model.id};tier=${SERVICE_TIERS.fast}`;
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (!mode || !isSupportedModel(ctx.model, mode)) return undefined;
    if (!event.payload || typeof event.payload !== "object") return undefined;
    if ((event.payload as JsonObject).model !== ctx.model?.id) return undefined;

    lastRequest = { model: modelKey(ctx.model!), mode };
    updateStatus(ctx);
    return {
      ...(event.payload as JsonObject),
      service_tier: SERVICE_TIERS[mode],
    };
  });

  // Pi 1.0+ exposes raw stream events. Older hosts leave the tier unconfirmed.
  const onStreamEvent = pi.on as unknown as (
    event: "provider_stream_event",
    handler: (event: { provider: string; model: string; data: unknown }, ctx: ExtensionContext) => void,
  ) => void;
  onStreamEvent("provider_stream_event", (event, ctx) => {
    if (!mode || !lastRequest || lastRequest.mode !== mode ||
        lastRequest.model !== modelKey({ provider: event.provider, id: event.model }) ||
        lastRequest.model !== (ctx.model && modelKey(ctx.model))) return;
    const data = asObject(event.data);
    // Pi exposes these Codex terminal events before normalizing them to response.completed.
    if (data?.type !== "response.completed" && !(event.provider === "openai-codex" &&
        (data?.type === "response.done" || data?.type === "response.incomplete"))) return;
    const tier = asObject(data.response)?.service_tier;
    // Display only known tier names, never arbitrary server strings in the terminal.
    if (typeof tier !== "string" ||
        !["auto", "default", "standard", "priority", "fast", "ultrafast", "flex", "scale"].includes(tier)) return;
    lastRequest.tier = tier;
    updateStatus(ctx);
    if (event.provider !== "openai-codex" &&
        tier !== SERVICE_TIERS[mode] && !(mode === "fast" && tier === "fast")) {
      ctx.ui.notify(`Requested GPT ${modeLabel(mode)} (service_tier: ${SERVICE_TIERS[mode]}), ` +
        `but the server reported ${tier}.`, "warning");
    }
  });
}
