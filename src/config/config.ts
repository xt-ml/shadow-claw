import { modelRegistry } from "../subsystems/providers/model-registry.js";
import { getDeploymentNamespace } from "../core/app-routes.js";

/** Default assistant name (used in trigger pattern) */

export const ASSISTANT_NAME = "ShadowClaw";

/**
 * Build a trigger pattern for the assistant name
 */
export function buildTriggerPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  return new RegExp(`(^|\\s)@${escaped}\\b`, "i");
}

export const TRIGGER_PATTERN = buildTriggerPattern(ASSISTANT_NAME);

/** How many recent messages to include in agent context */
export const CONTEXT_WINDOW_SIZE = 50;

/** Max tokens for API response (fallback for unknown models) */
export const DEFAULT_MAX_TOKENS = 8192;

/** Default max tool-use iterations per invocation */
export const DEFAULT_MAX_ITERATIONS = 50;

/**
 * Model-specific max output token limits.
 * Matched in order — first pattern whose string appears in the model ID wins.
 * More specific entries must come before broader ones.
 *
 * Sources:
 *   Anthropic: https://platform.claude.com/docs/en/about-claude/models/overview
 *   OpenAI:    https://platform.openai.com/docs/models
 */
export const MODEL_OUTPUT_LIMITS: Array<{
  pattern: string;
  maxTokens: number;
}> = [
  // Anthropic Claude Fable 5 / Fable family — 128k max output (1M context)
  { pattern: "claude-fable-5", maxTokens: 128000 },
  { pattern: "claude-fable", maxTokens: 128000 },
  // Anthropic Claude Mythos 5 / Mythos family — 128k max output (1M context)
  { pattern: "claude-mythos-5", maxTokens: 128000 },
  { pattern: "claude-mythos", maxTokens: 128000 },
  // Anthropic Claude Sonnet 5 — 128k max output (1M context)
  { pattern: "claude-sonnet-5", maxTokens: 128000 },
  // Anthropic Claude Opus 5 — 128k max output (1M context); must precede claude-opus-4
  { pattern: "claude-opus-5", maxTokens: 128000 },
  // Anthropic Claude Opus 4.8 — 128k max output (1M context); must precede claude-opus-4
  { pattern: "claude-opus-4-8", maxTokens: 128000 },
  // Anthropic Claude Opus 4.x — 128k max output
  { pattern: "claude-opus-4", maxTokens: 128000 },
  // Anthropic Claude Sonnet 4.x — 64k max output
  { pattern: "claude-sonnet-4", maxTokens: 64000 },
  // Anthropic Claude Haiku 5 — 128k max output
  { pattern: "claude-haiku-5", maxTokens: 128000 },
  // Anthropic Claude Haiku 4.x — 64k max output
  { pattern: "claude-haiku-4", maxTokens: 64000 },
  // Anthropic Claude 3.5 family — 8192 max output
  { pattern: "claude-3-5", maxTokens: 8192 },
  // Anthropic Claude 3 family — 4096 max output
  { pattern: "claude-3", maxTokens: 4096 },
  // OpenAI GPT-6 series (Astra, Sol, Luna) — up to 128k max output
  { pattern: "gpt-6-luna", maxTokens: 64000 },
  { pattern: "gpt-6-sol", maxTokens: 128000 },
  { pattern: "gpt-6-astra", maxTokens: 128000 },
  { pattern: "astra", maxTokens: 128000 },
  { pattern: "gpt-6", maxTokens: 128000 },
  // OpenAI GPT-5 variants — 128k max output
  { pattern: "gpt-5", maxTokens: 128000 },
  // Google Gemini 3.x and 2.5/2.0 families — 65536 max output
  { pattern: "gemini-3", maxTokens: 65536 },
  { pattern: "gemini-2.5", maxTokens: 65536 },
  { pattern: "gemini-2.0", maxTokens: 65536 },
  // OpenAI GPT-4o variants — 16384 max output
  { pattern: "gpt-4o", maxTokens: 16384 },
  // OpenAI GPT-4.1 — 32768 max output (1M context); must precede gpt-4 catch-all
  { pattern: "gpt-4.1", maxTokens: 32768 },
  // OpenAI GPT-4 Turbo — 4096 max output
  { pattern: "gpt-4-turbo", maxTokens: 4096 },
  // OpenAI GPT-4 (non-4o) — 8192 max output
  { pattern: "gpt-4", maxTokens: 8192 },
  // OpenAI GPT-3.5 — 4096 max output
  { pattern: "gpt-3.5", maxTokens: 4096 },
  // Qwen 2.5 family — 32k+ max output
  { pattern: "qwen-2.5", maxTokens: 32768 },
  // Qwen3.5 family (MTP etc.) — large context, 32k max output (must precede qwen3)
  { pattern: "Qwen3.5", maxTokens: 32768 },
  { pattern: "qwen3.5", maxTokens: 32768 },
  // Qwen3 family — 32k max output
  { pattern: "Qwen3", maxTokens: 32768 },
  { pattern: "qwen3", maxTokens: 32768 },
  // Gemma 4 family (covers unsloth GGUF variants served via Mesh LLM)
  { pattern: "gemma-4", maxTokens: 16384 },

  // ── Browser-native built-in engines ───────────────────────────────────
  // Chrome Gemini Nano — hard API cap 4,096–6,144 tokens
  { pattern: "gemini-nano", maxTokens: 4096 },
  // Edge Phi Mini / Aion — hard API cap ~9,216 tokens
  { pattern: "phi-mini", maxTokens: 9216 },
  { pattern: "aion", maxTokens: 9216 },

  // ── ONNX Community models (WebGPU/WASM, no enforced API cap) ──────────
  // Gemma 3 1B GQA — native 128K context; must precede gemma-3 catch-all
  { pattern: "gemma-3-1b-it-ONNX-GQA", maxTokens: 32768 },
  { pattern: "gemma-3-1b-it-ONNX", maxTokens: 32768 },
  // Gemma 3 catch-all
  { pattern: "gemma-3", maxTokens: 32768 },
  // Qwen3 0.6B ONNX — native 32K context
  { pattern: "Qwen3-0.6B-ONNX", maxTokens: 32768 },
  // Qwen3.5 ONNX variants
  { pattern: "Qwen3.5", maxTokens: 32768 },
  // Llama 3.2 1B/3B Instruct ONNX — native 128K context
  { pattern: "Llama-3.2", maxTokens: 32768 },
  // SmolLM2/SmolLM3 — smaller context
  { pattern: "SmolLM", maxTokens: 8192 },
  // DeepSeek-R1 Distill Qwen 1.5B — 128K native context
  { pattern: "DeepSeek-R1", maxTokens: 32768 },
  // Phi-3.5/Phi-4 mini ONNX — 128K native context
  { pattern: "Phi-4", maxTokens: 16384 },
  { pattern: "Phi-3.5", maxTokens: 16384 },
  // LFM2 1.2B ONNX
  { pattern: "LFM2", maxTokens: 16384 },
  // GPT-OSS 20B ONNX
  { pattern: "gpt-oss", maxTokens: 32768 },

  // ── Prompt API fallback (browser-built-in sentinel model ID) ──────────
  // Conservative default for unknown native browser models
  { pattern: "browser-built-in", maxTokens: 4096 },

  // Mesh LLM "mesh" routing model (MoA) — API reports context_length 242144
  { pattern: "mesh", maxTokens: 32768 },
  // OpenRouter Free — generous 32k fallback for routing
  { pattern: "openrouter/free", maxTokens: 32768 },
  // Ollama Qwen3 8B — 4096 max output
  { pattern: "qwen3:8b", maxTokens: 4096 },
  // Ollama Llama3 8B — 8192 max output (if you use it)
  { pattern: "llama3:8b", maxTokens: 8192 },
];

/**
 * Resolve max output tokens for a model ID.
 * Falls back to DEFAULT_MAX_TOKENS for unknown models.
 */
export function getModelMaxTokens(modelId: string): number {
  if (!modelId) {
    return DEFAULT_MAX_TOKENS;
  }

  // Check dynamic registry first
  const info = modelRegistry.getModelInfo(modelId);
  if (info) {
    // If the provider specifies maxOutput natively:
    if (typeof info.maxOutput === "number") {
      // If the provider set maxOutput equal to the total contextWindow (e.g. Nemotron=128k),
      // we must cap it so total requested tokens don't exceed the window.
      // E.g. Math.min(128000, 32768) prevents 400 errors for long outputs.
      const safeMax = info.contextWindow
        ? Math.max(8192, Math.floor(info.contextWindow / 2))
        : 32768;

      return Math.min(info.maxOutput, safeMax);
    }

    // Registry hit but no explicit maxOutput.
    // Scale the ceiling with the context window so large-context models
    // (e.g. Mesh LLM mesh 242k, Qwen3.5 262k) aren't hard-capped at 32k.
    if (info.contextWindow) {
      let ceiling: number;
      if (info.contextWindow >= 200_000) {
        ceiling = 131_072; // very-large-context models
      } else if (info.contextWindow >= 100_000) {
        ceiling = 65_536; // large-context models
      } else {
        ceiling = 32_768; // standard models
      }

      return Math.min(ceiling, Math.floor(info.contextWindow / 2));
    }
  }

  for (const { pattern, maxTokens } of MODEL_OUTPUT_LIMITS) {
    if (modelId.includes(pattern)) {
      return maxTokens;
    }
  }

  return DEFAULT_MAX_TOKENS;
}

/** Default provider */
export const DEFAULT_PROVIDER = "transformers_js_browser";

/** Task scheduler check interval (ms) */
export const SCHEDULER_INTERVAL = 60_000;

/** Message processing loop interval (ms) */
export const PROCESS_LOOP_INTERVAL = 100;

/** Fetch tool response truncation limit (100 KB to match tool description) */
export const FETCH_MAX_RESPONSE = 102_400;

/** Default bash tool timeout in WebVM (seconds) */
export const BASH_DEFAULT_TIMEOUT_SEC = 900;

/** Max bash tool timeout in WebVM (seconds) */
export const BASH_MAX_TIMEOUT_SEC = 1_800;

/** Default VM backend engine */
export const DEFAULT_VM_ENGINE = "unkernel" as const;

/** Default VM boot mode */
export const DEFAULT_VM_BOOT_MODE = "disabled" as const;

export const WEBVM_DISABLED_MESSAGE =
  "WebVM is disabled. Enable it in Settings to use WebVM.";

/** Default VM network relay URL */
export const DEFAULT_VM_NETWORK_RELAY_URL = "wss://relay.widgetry.org/";

/** Default Unkernel network mode */
export const DEFAULT_VM_UNKERNEL_NET_MODE = "auto" as const;

/** Default Unkernel guest distribution */
export const DEFAULT_VM_UNKERNEL_DISTRO = "alpine" as const;

/** Default Unkernel Wisp server URL (unconfigured by default) */
export const DEFAULT_VM_UNKERNEL_WISP_URL = "";

/** Default Unkernel Gateway server URL (unconfigured by default) */
export const DEFAULT_VM_UNKERNEL_GATEWAY_URL = "";

/** Default Unkernel Alpine package mirror override (empty = auto round-robin) */
export const DEFAULT_VM_UNKERNEL_ALPINE_MIRROR = "";

/** Default Unkernel Debian package mirror override (empty = auto round-robin) */
export const DEFAULT_VM_UNKERNEL_DEBIAN_MIRROR = "";

/** Default Sound Output forwarding state for WebVM (Unkernel + v86) */
export const DEFAULT_VM_SOUND_ENABLED = true;

/** Default WebUSB (`kwusb`) controller availability for Unkernel WebVM (no prompts on boot) */
export const DEFAULT_VM_USB_ENABLED = true;

/** Default Web Bluetooth (`kwbt`) controller availability for Unkernel WebVM (no prompts on boot) */
export const DEFAULT_VM_BLUETOOTH_ENABLED = true;

/** Default Web Serial (`kwserial`) controller availability for Unkernel WebVM (no prompts on boot) */
export const DEFAULT_VM_SERIAL_ENABLED = true;

/** Default X11 display forwarding state for Unkernel WebVM */
export const DEFAULT_VM_X11_ENABLED = true;

/** Default X11 desktop backdrop state (transparent & click-through by default) */
export const DEFAULT_VM_X11_BACKDROP = false;

/** Default X11 transport for Unkernel WebVM ("tcp" | "unix") */
export const DEFAULT_VM_X11_TRANSPORT = "tcp" as const;

/**
 * Default hosted WebVM asset root used by Settings and worker startup when
 * vm_boot_host has never been configured.
 */
export const DEFAULT_VM_BOOT_HOST = "https://xt-ml.github.io/v86/";

/** Legacy IndexedDB database name (unnamespaced) */
export const LEGACY_DB_NAME = "shadowclaw";

/** Get current deployment IndexedDB database name */
export function getDbName(): string {
  const ns = getDeploymentNamespace();
  return ns ? `shadowclaw-${ns}` : LEGACY_DB_NAME;
}

/** IndexedDB database name */
export const DB_NAME = getDbName();

/** IndexedDB version */
export const DB_VERSION = 2;

/** Legacy OPFS root directory name (unnamespaced) */
export const LEGACY_OPFS_ROOT = "shadowclaw";

/** Get current deployment OPFS root directory name */
export function getOpfsRootName(): string {
  const ns = getDeploymentNamespace();
  return ns ? `shadowclaw-${ns}` : LEGACY_OPFS_ROOT;
}

/** OPFS root directory name */
export const OPFS_ROOT = "shadowclaw";

/** Default group for browser chat */
export const DEFAULT_GROUP_ID = "br:main";

/** Default group for server/headless CLI agent execution */
export const DEFAULT_SERVER_GROUP_ID = "server:main";

/** Telegram Bot API base URL */
export const TELEGRAM_API_BASE = "https://api.telegram.org/bot";

/** Same-origin Telegram proxy base URL */
export const TELEGRAM_PROXY_BASE = "/telegram/bot";

/** Telegram message length limit */
export const TELEGRAM_MAX_LENGTH = 4096;

/** Telegram long-poll timeout in seconds */
export const TELEGRAM_POLL_TIMEOUT = 30;

/** iMessage bridge long-poll timeout in seconds */
export const IMESSAGE_POLL_TIMEOUT = 25;

/** iMessage bridge request timeout in milliseconds */
export const IMESSAGE_REQUEST_TIMEOUT_MS = 15000;

/** PeerJS public cloud signaling server host (default, no self-hosted server required) */
export const PEERJS_DEFAULT_HOST = "0.peerjs.com";

/** PeerJS public cloud signaling server port */
export const PEERJS_DEFAULT_PORT = 443;

/** PeerJS public cloud signaling server path */
export const PEERJS_DEFAULT_PATH = "/";

/** Whether to use TLS for PeerJS signaling (true for the public cloud) */
export const PEERJS_DEFAULT_SECURE = true;

/** Bedrock proxy endpoint (models fetched dynamically) */
export const BEDROCK_PROXY_URL = "http://localhost:8888/bedrock-proxy/invoke";

/** Bedrock proxy models endpoint */
export const BEDROCK_PROXY_MODELS_URL =
  "http://localhost:8888/bedrock-proxy/models";

/** Transformers.js local proxy endpoint (Node-side inference) */
export const TRANSFORMERS_JS_PROXY_URL =
  "http://localhost:8888/transformers-js-proxy/chat/completions";

/** Transformers.js local proxy models endpoint */
export const TRANSFORMERS_JS_PROXY_MODELS_URL =
  "http://localhost:8888/transformers-js-proxy/models";

/** Llamafile proxy endpoint (local binary execution) */
export const LLAMAFILE_PROXY_URL =
  "http://localhost:8888/llamafile-proxy/chat/completions";

/** Llamafile proxy models endpoint */
export const LLAMAFILE_PROXY_MODELS_URL =
  "http://localhost:8888/llamafile-proxy/models";

/** Llamafile proxy tools endpoint */
export const LLAMAFILE_PROXY_TOOLS_URL =
  "http://localhost:8888/llamafile-proxy/tools";

/** Agentfile proxy endpoint (local autonomous binary execution) */
export const AGENTFILE_PROXY_URL =
  "http://localhost:8888/agentfile-proxy/chat/completions";

/** Agentfile proxy models endpoint */
export const AGENTFILE_PROXY_MODELS_URL =
  "http://localhost:8888/agentfile-proxy/models";

/** Agentfile proxy tools endpoint */
export const AGENTFILE_PROXY_TOOLS_URL =
  "http://localhost:8888/agentfile-proxy/tools";

/** Ollama proxy endpoint (local LLM server) */
export const OLLAMA_PROXY_URL =
  "http://localhost:8888/ollama-proxy/chat/completions";

/** Ollama proxy models endpoint */
export const OLLAMA_PROXY_MODELS_URL =
  "http://localhost:8888/ollama-proxy/models";

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  format:
    | "openai"
    | "anthropic"
    | "prompt_api"
    | "transformers_js"
    | "google"
    | "mesh-llm";
  apiKeyHeader: string;
  apiKeyHeaderFormat?: string;
  headers: Record<string, string>;
  defaultModel: string;
  models?: string[];
  modelsUrl?: string;
  requiresApiKey?: boolean;
  /**
   * Whether the provider endpoint returns SSE streams.
   * When true, the proxy must support returning an SSE stream when the request
   * includes `stream: true`. The orchestrator will only enable streaming when
   * this flag is explicitly `true`.
   */
  supportsStreaming?: boolean;
  /**
   * How this provider accepts reasoning/thinking control.
   * - `reasoning`: flat payload.reasoning object (OpenRouter style)
   * - `thinking`: Anthropic payload.thinking block (Bedrock Anthropic style)
   * - `thinkingConfig`: payload.reasoning translated server-side for Google proxies
   */
  reasoningParam?: "reasoning" | "thinking" | "thinkingConfig";
}

export type ProviderAuthMode = "token" | "basic" | "oauth";

export type ServiceType =
  "http_api" | "git_remote" | "mcp_remote" | "webmcp_local";

export type AuthType =
  "none" | "token" | "oauth" | "basic_userpass" | "custom_header" | "ssh_key";

export type OAuthClientAuthMethod = "request_body" | "basic_header";

export type OAuthScopeSeparator = "space" | "comma";

export interface ProviderTokenAuthScheme {
  headerName: string;
  headerPrefix?: string;
}

export interface OAuthProviderFlowCapabilities {
  authorizeUrl: string;
  tokenUrl: string;
  refreshUrl?: string;
  redirectUri?: string;
  defaultScopes: string[];
  usePkce: boolean;
  clientAuthMethod: OAuthClientAuthMethod;
  scopeSeparator: OAuthScopeSeparator;
}

export interface GeneralAccountProviderCapabilities {
  providerId: string;
  name: string;
  aliases?: string[];
  modes: ProviderAuthMode[];
  defaultMode: ProviderAuthMode;
  serviceTypes?: ServiceType[];
  authTypes?: AuthType[];
  tokenAuth: {
    token: ProviderTokenAuthScheme;
    oauth: ProviderTokenAuthScheme;
    basic?: ProviderTokenAuthScheme;
  };
  tokenAuthByServiceType?: Partial<
    Record<
      ServiceType,
      {
        token: ProviderTokenAuthScheme;
        oauth: ProviderTokenAuthScheme;
        basic?: ProviderTokenAuthScheme;
      }
    >
  >;
  oauth?: OAuthProviderFlowCapabilities;
}

export interface ProviderAuthCapabilities {
  providerId: string;
  modes: ProviderAuthMode[];
  defaultMode: ProviderAuthMode;
}

export interface OAuthProviderDefinition {
  id: string;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  redirectUri?: string;
  defaultScopes: string[];
  usePkce: boolean;
  clientAuthMethod?: OAuthClientAuthMethod;
  scopeSeparator?: OAuthScopeSeparator;
}

/**
 * Unified provider capability catalog for "General Accounts".
 *
 * Goal: onboarding providers should be mostly data/configuration, not custom code.
 * This schema covers auth modes, OAuth endpoints/settings, and request auth headers.
 */
export const GENERAL_ACCOUNT_PROVIDER_CAPABILITIES: Record<
  string,
  GeneralAccountProviderCapabilities
> = {
  github: {
    providerId: "github",
    name: "GitHub",
    aliases: ["github", "api.github.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api", "git_remote"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "token " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      defaultScopes: ["repo", "read:user"],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  gitlab: {
    providerId: "gitlab",
    name: "GitLab",
    aliases: ["gitlab", "gitlab.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api", "git_remote"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "PRIVATE-TOKEN", headerPrefix: "" },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    tokenAuthByServiceType: {
      git_remote: {
        token: { headerName: "Authorization", headerPrefix: "Bearer " },
        oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
      },
    },
    oauth: {
      authorizeUrl: "https://gitlab.com/oauth/authorize",
      tokenUrl: "https://gitlab.com/oauth/token",
      defaultScopes: ["read_api", "read_user"],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  figma: {
    providerId: "figma",
    name: "Figma",
    aliases: ["figma", "api.figma.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "X-Figma-Token", headerPrefix: "" },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://www.figma.com/oauth",
      tokenUrl: "https://api.figma.com/v1/oauth/token",
      refreshUrl: "https://api.figma.com/v1/oauth/refresh",
      // Leave empty so no scope param is sent unless user explicitly overrides.
      // When entering multiple scopes, separate them with spaces.
      defaultScopes: [],
      usePkce: true,
      clientAuthMethod: "basic_header",
      scopeSeparator: "space",
    },
  },
  notion: {
    providerId: "notion",
    name: "Notion",
    aliases: ["notion", "api.notion.com", "notion.so"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://api.notion.com/v1/oauth/authorize",
      tokenUrl: "https://api.notion.com/v1/oauth/token",
      defaultScopes: [],
      usePkce: true,
      clientAuthMethod: "basic_header",
      scopeSeparator: "space",
    },
  },
  microsoft_graph: {
    providerId: "microsoft_graph",
    name: "Microsoft Graph",
    aliases: ["microsoft", "graph.microsoft.com", "microsoft_graph"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl:
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      defaultScopes: ["openid", "profile", "offline_access", "User.Read"],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  yahoo_mail: {
    providerId: "yahoo_mail",
    name: "Yahoo Mail",
    aliases: ["yahoo", "yahoo_mail", "mail.yahoo.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://api.login.yahoo.com/oauth2/request_auth",
      tokenUrl: "https://api.login.yahoo.com/oauth2/get_token",
      defaultScopes: ["mail-r", "mail-w"],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  google: {
    providerId: "google",
    name: "Google",
    aliases: ["google", "googleapis.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      defaultScopes: ["openid", "profile", "email"],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  atlassian: {
    providerId: "atlassian",
    name: "Atlassian",
    aliases: ["atlassian", "api.atlassian.com"],
    modes: ["oauth", "token", "basic"],
    defaultMode: "basic",
    serviceTypes: ["http_api", "git_remote"],
    authTypes: ["token", "oauth", "basic_userpass"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
      basic: { headerName: "Authorization", headerPrefix: "Basic " },
    },
    oauth: {
      authorizeUrl: "https://auth.atlassian.com/authorize",
      tokenUrl: "https://auth.atlassian.com/oauth/token",
      defaultScopes: [],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  slack: {
    providerId: "slack",
    name: "Slack",
    aliases: ["slack", "slack.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://slack.com/oauth/v2/authorize",
      tokenUrl: "https://slack.com/api/oauth.v2.access",
      defaultScopes: [],
      usePkce: false,
      clientAuthMethod: "request_body",
      scopeSeparator: "comma",
    },
  },
  linear: {
    providerId: "linear",
    name: "Linear",
    aliases: ["linear", "api.linear.app", "linear.app"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api"],
    authTypes: ["token", "oauth"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://linear.app/oauth/authorize",
      tokenUrl: "https://api.linear.app/oauth/token",
      defaultScopes: [],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  azure_devops: {
    providerId: "azure_devops",
    name: "Azure DevOps",
    aliases: ["azure_devops", "dev.azure.com"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["http_api", "git_remote"],
    authTypes: ["token", "oauth", "basic_userpass", "ssh_key"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    tokenAuthByServiceType: {
      git_remote: {
        token: { headerName: "Authorization", headerPrefix: "Basic " },
        oauth: { headerName: "Authorization", headerPrefix: "Basic " },
      },
    },
    oauth: {
      authorizeUrl: "https://app.vssps.visualstudio.com/oauth2/authorize",
      tokenUrl: "https://app.vssps.visualstudio.com/oauth2/token",
      defaultScopes: ["vso.code", "vso.profile", "offline_access"],
      usePkce: false,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
  custom_mcp: {
    providerId: "custom_mcp",
    name: "Custom MCP",
    aliases: ["custom_mcp"],
    modes: ["oauth", "token"],
    defaultMode: "oauth",
    serviceTypes: ["mcp_remote", "webmcp_local"],
    authTypes: ["none", "token", "oauth", "custom_header", "ssh_key"],
    tokenAuth: {
      token: { headerName: "Authorization", headerPrefix: "Bearer " },
      oauth: { headerName: "Authorization", headerPrefix: "Bearer " },
    },
    oauth: {
      authorizeUrl: "https://example.com/oauth/authorize",
      tokenUrl: "https://example.com/oauth/token",
      defaultScopes: [],
      usePkce: true,
      clientAuthMethod: "request_body",
      scopeSeparator: "space",
    },
  },
};

/**
 * OAuth provider catalog used by both UI and server-side allowlist enforcement.
 * Only providers listed here can be used by /oauth/authorize.
 */
export const OAUTH_PROVIDER_DEFINITIONS: Record<
  string,
  OAuthProviderDefinition
> = Object.fromEntries(
  Object.values(GENERAL_ACCOUNT_PROVIDER_CAPABILITIES)
    .filter((provider) => !!provider.oauth)
    .map((provider) => {
      const oauth = provider.oauth!;

      return [
        provider.providerId,
        {
          id: provider.providerId,
          name: provider.name,
          authorizeUrl: oauth.authorizeUrl,
          tokenUrl: oauth.tokenUrl,
          redirectUri: oauth.redirectUri,
          defaultScopes: oauth.defaultScopes,
          usePkce: oauth.usePkce,
          clientAuthMethod: oauth.clientAuthMethod,
          scopeSeparator: oauth.scopeSeparator,
        },
      ];
    }),
) as Record<string, OAuthProviderDefinition>;

/**
 * Provider-level auth mode support for non-LLM endpoint credentials.
 * Used by Accounts and tool auth resolution to support dual-mode PAT/OAuth flows.
 */
export const PROVIDER_AUTH_CAPABILITIES: Record<
  string,
  ProviderAuthCapabilities
> = Object.fromEntries(
  Object.values(GENERAL_ACCOUNT_PROVIDER_CAPABILITIES).map((provider) => [
    provider.providerId,
    {
      providerId: provider.providerId,
      modes: provider.modes,
      defaultMode: provider.defaultMode,
    },
  ]),
) as Record<string, ProviderAuthCapabilities>;

/**
 * Shared baseline ONNX model IDs for Transformers.js providers (local proxy & browser).
 */
export const SHARED_TRANSFORMERS_JS_MODELS: string[] = [
  "onnx-community/Qwen3-0.6B-ONNX",
  "onnx-community/gemma-3-1b-it-ONNX",
  "onnx-community/gemma-3-1b-it-ONNX-GQA",
  "onnx-community/gemma-4-E2B-it-ONNX",
  "onnx-community/gemma-4-E4B-it-ONNX",
  "onnx-community/gemma-4-E9B-it-ONNX",
  "onnx-community/gemma-4-E27B-it-ONNX",
  "onnx-community/gemma-4-12B-it-ONNX",
  "onnx-community/gemma-4-E2B-it-qat-mobile-ONNX",
  "onnx-community/gemma-4-E4B-it-qat-mobile-ONNX",
  "onnx-community/gemma-4-12B-it-qat-mobile-ONNX",
  "onnx-community/Phi-3.5-mini-instruct-onnx-web",
  "onnx-community/Phi-4-mini-instruct-ONNX",
  "onnx-community/Llama-3.2-1B-Instruct-ONNX",
  "onnx-community/Llama-3.2-3B-Instruct-ONNX",
  "webgpu/Qwen3-4B-ONNX",
  "onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX",
  "onnx-community/gpt-oss-20b-ONNX",
  "onnx-community/LFM2-1.2B-ONNX",
  "LiquidAI/LFM2.5-1.2B-Thinking-ONNX",
  "HuggingFaceTB/SmolLM3-3B-ONNX",
  "onnx-community/Qwen3.5-0.8B-ONNX-OPT",
  "onnx-community/Qwen3.5-4B-ONNX-OPT",
];

/**
 * LLM Provider definitions
 *
 * Each provider specifies how to make API calls and format messages
 *
 */
export const PROVIDERS: Record<string, ProviderConfig> = {
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    format: "openai",
    apiKeyHeader: "Authorization",
    apiKeyHeaderFormat: "Bearer {key}",
    headers: {
      "HTTP-Referer": "https://xt-ml.github.io/shadow-claw/",
      "X-OpenRouter-Title": "ShadowClaw",
    },
    defaultModel: "openrouter/free",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    requiresApiKey: true,
    supportsStreaming: true,
    reasoningParam: "reasoning",
  },
  huggingface: {
    id: "huggingface",
    name: "HuggingFace",
    baseUrl: "https://router.huggingface.co/v1/chat/completions",
    format: "openai",
    apiKeyHeader: "Authorization",
    apiKeyHeaderFormat: "Bearer {key}",
    headers: {},
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct",
    modelsUrl: "https://router.huggingface.co/v1/models",
    requiresApiKey: true,
    supportsStreaming: true,
  },
  bedrock_proxy: {
    id: "bedrock_proxy",
    name: "AWS Bedrock (Local Proxy)",
    baseUrl: BEDROCK_PROXY_URL,
    format: "anthropic",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "anthropic.claude-sonnet-5-v1:0",
    modelsUrl: BEDROCK_PROXY_MODELS_URL,
    requiresApiKey: false,
    supportsStreaming: true,
    reasoningParam: "thinking",
  },
  gemini_proxy: {
    id: "gemini_proxy",
    name: "Gemini (Local Proxy)",
    baseUrl: "http://localhost:8888/gemini-proxy/chat/completions",
    format: "openai",
    apiKeyHeader: "x-goog-api-key",
    headers: {},
    defaultModel: "gemini-2.5-flash",
    modelsUrl: "http://localhost:8888/gemini-proxy/models",
    requiresApiKey: true,
    supportsStreaming: true,
    reasoningParam: "thinkingConfig",
  },
  vertex_ai: {
    id: "vertex_ai",
    name: "Vertex AI (Local Proxy)",
    baseUrl: "http://localhost:8888/vertex-ai-proxy/chat/completions",
    format: "openai",
    apiKeyHeader: "x-vertex-project",
    headers: {},
    defaultModel: "gemini-2.5-flash",
    modelsUrl: "http://localhost:8888/vertex-ai-proxy/models",
    requiresApiKey: true,
    supportsStreaming: true,
    reasoningParam: "thinkingConfig",
  },
  "mesh-llm": {
    id: "mesh-llm",
    name: "Mesh LLM (Local Proxy)",
    baseUrl: "http://localhost:8888/mesh-llm-proxy/chat/completions",
    format: "mesh-llm",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "mesh",
    modelsUrl: "http://localhost:8888/mesh-llm-proxy/models",
    requiresApiKey: false,
    supportsStreaming: true,
  },
  ollama: {
    id: "ollama",
    name: "Ollama (Local Proxy)",
    baseUrl: OLLAMA_PROXY_URL,
    format: "openai",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "qwen3:8b",
    modelsUrl: OLLAMA_PROXY_MODELS_URL,
    requiresApiKey: false,
    supportsStreaming: true,
  },
  llamafile: {
    id: "llamafile",
    name: "Llamafile (Local Proxy)",
    baseUrl: LLAMAFILE_PROXY_URL,
    format: "openai",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "Qwen3.5-9B-Q5_K_S",
    modelsUrl: LLAMAFILE_PROXY_MODELS_URL,
    requiresApiKey: false,
    supportsStreaming: true,
  },
  agentfile: {
    id: "agentfile",
    name: "Agentfile (Local Binary)",
    baseUrl: AGENTFILE_PROXY_URL,
    format: "openai",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "default.agentfile",
    modelsUrl: AGENTFILE_PROXY_MODELS_URL,
    requiresApiKey: false,
    supportsStreaming: true,
  },
  transformers_js_local: {
    id: "transformers_js_local",
    name: "Transformers.js (Local Proxy)",
    baseUrl: TRANSFORMERS_JS_PROXY_URL,
    format: "openai",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "onnx-community/Qwen3-0.6B-ONNX",
    modelsUrl: TRANSFORMERS_JS_PROXY_MODELS_URL,
    models: [...SHARED_TRANSFORMERS_JS_MODELS],
    requiresApiKey: false,
    supportsStreaming: true,
  },
  transformers_js_browser: {
    id: "transformers_js_browser",
    name: "Transformers.js (Browser)",
    baseUrl: "local://transformers-js",
    format: "transformers_js",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "onnx-community/Qwen3-0.6B-ONNX",
    modelsUrl: "https://huggingface.co/api/models?author=onnx-community",
    models: [...SHARED_TRANSFORMERS_JS_MODELS],
    requiresApiKey: false,
    supportsStreaming: false,
  },
  litert_lm_browser: {
    id: "litert_lm_browser",
    name: "LiteRT-LM (Browser)",
    baseUrl: "local://litert-lm",
    format: "transformers_js",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "litert-community/gemma-4-E2B-it-litert-lm",
    modelsUrl: "https://huggingface.co/api/models?author=litert-community",
    models: [
      "litert-community/gemma-4-E2B-it-litert-lm",
      "litert-community/gemma-4-E4B-it-litert-lm",
    ],
    requiresApiKey: false,
    supportsStreaming: false,
  },
  prompt_api: {
    id: "prompt_api",
    name: "Prompt API (Browser)",
    baseUrl: "builtin://language-model",
    format: "prompt_api",
    apiKeyHeader: "Authorization",
    headers: {},
    defaultModel: "browser-built-in",
    models: ["browser-built-in"],
    requiresApiKey: false,
    supportsStreaming: false,
  },
};

/**
 * Get provider configuration by ID
 */
export function getProvider(providerId: string): ProviderConfig | null {
  const provider = PROVIDERS[providerId];
  if (!provider) return null;
  if (typeof process !== "undefined" && process?.env) {
    if (providerId === "openrouter" && process.env.OPENROUTER_BASE_URL) {
      return { ...provider, baseUrl: process.env.OPENROUTER_BASE_URL };
    }
    if (providerId === "huggingface" && process.env.HUGGINGFACE_BASE_URL) {
      return { ...provider, baseUrl: process.env.HUGGINGFACE_BASE_URL };
    }
  }
  return provider;
}

/**
 * Get the default provider configuration
 */
export function getDefaultProvider(): ProviderConfig {
  return PROVIDERS[DEFAULT_PROVIDER];
}

/**
 * Get list of available provider IDs
 */
export function getAvailableProviders(): string[] {
  return Object.keys(PROVIDERS);
}

/**
 * Get the config key used to store an API key for a specific provider.
 */
export function getProviderApiKeyConfigKey(providerId: string): string {
  return `api_key:${providerId}`;
}

export function getGeneralAccountProviderCapabilities(
  providerId: string,
): GeneralAccountProviderCapabilities | null {
  return GENERAL_ACCOUNT_PROVIDER_CAPABILITIES[providerId] || null;
}

export function getProviderTokenAuthScheme(
  providerId: string,
  authMode: ProviderAuthMode,
  serviceType: ServiceType = "http_api",
): ProviderTokenAuthScheme | null {
  const provider = getGeneralAccountProviderCapabilities(providerId);
  if (!provider) {
    return null;
  }

  const byServiceType =
    provider.tokenAuthByServiceType?.[serviceType]?.[authMode];
  if (byServiceType) {
    return byServiceType;
  }

  return provider.tokenAuth[authMode] || null;
}

export function getProviderAuthCapabilities(
  providerId: string,
): ProviderAuthCapabilities | null {
  return PROVIDER_AUTH_CAPABILITIES[providerId] || null;
}

export function getOAuthProviderDefinition(
  providerId: string,
): OAuthProviderDefinition | null {
  return OAUTH_PROVIDER_DEFINITIONS[providerId] || null;
}

/** Config keys */
export const CONFIG_KEYS = {
  ACTIVE_TOOL_PROFILE: "active_tool_profile",
  ACTIVITY_LOG_DISK_LOGGING_ENABLED: "activity_log_disk_logging_enabled",
  ALLOWED_CUSTOM_ELEMENTS: "allowed_custom_elements",
  ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS: "allowed_custom_element_host_patterns",
  ALLOWED_IFRAME_HOST_PATTERNS: "allowed_iframe_host_patterns",
  API_KEY: "api_key",
  ASSISTANT_NAME: "assistant_name",
  BEDROCK_AUTH_MODE: "bedrock_auth_mode",
  BEDROCK_PROFILE_FALLBACK: "bedrock_profile_fallback",
  BEDROCK_REGION_FALLBACK: "bedrock_region_fallback",
  BUILTIN_AI_SUBAGENT_ROUTING: "builtin_ai_subagent_routing",
  BUILTIN_AI_TOOLS_BACKEND: "builtin_ai_tools_backend",
  CALL_NOTIFICATIONS_ENABLED: "call_notifications_enabled",
  CALL_RINGBACK_ENABLED: "call_ringback_enabled",
  CALL_RINGTONE_ENABLED: "call_ringtone_enabled",
  CALL_RINGTONE_NAME: "call_ringtone_name",
  CALL_RINGTONE_URL: "call_ringtone_url",
  CALL_RINGTONE_VOLUME: "call_ringtone_volume",
  CHANNEL_ENABLED_PREFIX: "channel_enabled:",
  CHAT_INPUT_AREA_HEIGHT: "chat_input_area_height",
  CHAT_SPLIT_VIEW_ENABLED: "chat_split_view_enabled",
  CHAT_SPLIT_VIEW_HEIGHT: "chat_split_view_height",
  COMPACTION_ENGINE_PREFERENCE: "compaction_engine_preference",
  CONTEXT_COMPRESSION_ENABLED: "context_compression_enabled",
  CONTROL_PLANE_CLIENT_ID: "control_plane_client_id",
  CONTROL_PLANE_ENABLED: "control_plane_enabled",
  CONTROL_PLANE_TRANSPORT: "control_plane_transport",
  CONTROL_PLANE_URL: "control_plane_url",
  CONVERSATIONS_HEIGHT: "conversations_height",
  CUSTOM_TOOLS: "custom_tools",
  DB_MIGRATED_FROM_LEGACY: "db_migrated_from_legacy",
  DECLARATIVE_TOOLS_ENABLED: "declarative_tools_enabled",
  DEFAULT_PINNED_PAGE: "default_pinned_page",
  DIRECT_TOOL_COMMAND_POLICY: "direct_tool_command_policy",
  ENABLED_TOOLS: "enabled_tools",
  FILES_UPLOAD_APPEND_ULID: "files_upload_append_ulid",
  GIT_ACCOUNTS: "git_accounts",
  GIT_AUTHOR_EMAIL: "git_author_email",
  GIT_AUTHOR_NAME: "git_author_name",
  GIT_CORS_PROXY: "git_cors_proxy",
  GIT_DEFAULT_ACCOUNT: "git_default_account",
  GIT_PASSWORD: "git_password",
  GIT_PROXY_URL: "git_proxy_url",
  GIT_TOKEN: "git_token",
  GIT_USERNAME: "git_username",
  IMESSAGE_API_KEY: "imessage_api_key",
  IMESSAGE_CHAT_IDS: "imessage_chat_ids",
  IMESSAGE_SERVER_URL: "imessage_server_url",
  INTEGRATION_CONNECTIONS: "integration_connections",
  FILE_VIEWER_MONACO_ENABLED: "file_viewer_monaco_enabled",
  MARKDOWN_FRONTMATTER_CHAT: "markdown_frontmatter_chat",
  MARKDOWN_FRONTMATTER_FILE_VIEWER: "markdown_frontmatter_file_viewer",
  MARKDOWN_FRONTMATTER_PAGES: "markdown_frontmatter_pages",
  MARKDOWN_FRONTMATTER_TASKS: "markdown_frontmatter_tasks",
  LAST_ACTIVE_GROUP: "last_active_group",
  LAST_ACTIVE_PAGE: "last_active_page",
  LAST_SELECTED_PINNED_PAGE: "last_selected_pinned_page",
  LLAMAFILE_HOST: "llamafile_host",
  LLAMAFILE_MODE: "llamafile_mode",
  LLAMAFILE_OFFLINE: "llamafile_offline",
  LLAMAFILE_PORT: "llamafile_port",
  MAIN_GROUP_INDEX_SUPPRESSED: "main_group_index_suppressed",
  MAIN_GROUP_README_SUPPRESSED: "main_group_readme_suppressed",
  MAX_ITERATIONS: "max_iterations",
  MAX_TOKENS: "max_tokens",
  MESH_LLM_HOST: "mesh_llm_host",
  MODEL: "model",
  OAUTH_PROVIDER_DEFINITIONS: "oauth_provider_definitions",
  OPFS_MIGRATED_FROM_LEGACY: "opfs_migrated_from_legacy",
  OVERRIDE_PRERENDER_SKELETON: "override_prerender_skeleton",
  PAGES_ALLOW_LIST: "pages_allow_list",
  PAGES_AUTO_REFRESH_INTERVAL: "pages_auto_refresh_interval",
  PAGES_DENY_LIST: "pages_deny_list",
  PAGES_LIST: "pages_list",
  PASSPHRASE_SALT: "passphrase_salt",
  PASSPHRASE_VERIFY: "passphrase_verify",
  PROMPT_API_BACKEND: "prompt_api_backend",
  PROMPT_API_DTYPE_STRATEGY: "prompt_api_dtype_strategy",
  PROMPT_API_FALLBACK_MODEL: "prompt_api_fallback_model",
  PROMPT_API_ONBOARDING_SEEN: "prompt_api_onboarding_seen",
  TRANSFORMERS_JS_ONBOARDING_SEEN: "transformers_js_onboarding_seen",
  PEERJS_ICE_SERVERS: "peerjs_ice_servers",
  PEERJS_SHARE_ICE_IN_JOIN: "peerjs_share_ice_in_join",
  PEERJS_IDENTITY_ALG: "peerjs_identity_alg",
  PEERJS_MULTI_RENDEZVOUS_ENABLED: "peerjs_multi_rendezvous_enabled",
  PEERJS_NOSTR_RELAYS: "peerjs_nostr_relays",
  PEERJS_WEBTORRENT_TRACKERS: "peerjs_webtorrent_trackers",
  PEERJS_MY_ALIAS: "peerjs_my_alias",
  PEERJS_MY_PEER_ID: "peerjs_my_peer_id",
  PEERJS_PEER_ALIASES: "peerjs_peer_aliases",
  PEERJS_SERVER_HOST: "peerjs_server_host",
  PEERJS_SERVER_PATH: "peerjs_server_path",
  PEERJS_SERVER_PORT: "peerjs_server_port",
  PEERJS_SERVER_SECURE: "peerjs_server_secure",
  PEERJS_TRUST_STORE: "peerjs_trust_store",
  PEERJS_TRUSTED_PEER_IDS: "peerjs_trusted_peer_ids",
  PROVIDER: "provider",
  PROXY_URL: "proxy_url",
  PUSH_PROXY_URL: "push_proxy_url",
  RATE_LIMIT_AUTO_ADAPT: "rate_limit_auto_adapt",
  RATE_LIMIT_CALLS_PER_MINUTE: "rate_limit_calls_per_minute",
  REASONING_EFFORT: "reasoning_effort",
  REMOTE_MCP_CONNECTIONS: "remote_mcp_connections",
  SERVICE_ACCOUNTS: "service_accounts",
  SERVICE_DEFAULT_ACCOUNT: "service_default_account",
  SHARED_FOLDERS: "shared_folders",
  SIDEBAR_CHAT_HIDDEN: "sidebar_chat_hidden",
  SIDEBAR_DEFAULT_PAGE: "sidebar_default_page",
  SIDEBAR_FILES_HIDDEN: "sidebar_files_hidden",
  SIDEBAR_PAGES_HIDDEN: "sidebar_pages_hidden",
  SIDEBAR_TASKS_HIDDEN: "sidebar_tasks_hidden",
  SIDEBAR_WIDTH: "sidebar_width",
  SITE_CONFIG_SEEDED: "site_config_seeded",
  STATIC_MAIN_SITE_SEEDED: "static_main_site_seeded",
  STORAGE_HANDLE: "storage_handle",
  SUBSCRIBER_ID: "subscriber_id",
  STREAMING_ENABLED: "streaming_enabled",
  SUBAGENT_MAX_PARALLEL: "subagent_max_parallel",
  SUBAGENT_WORKSPACE_MODE: "subagent_workspace_mode",
  SUPPRESSED_PAGES_LIST: "suppressed_pages_list",
  SYSTEM_PROMPT_OVERRIDE: "system_prompt_override",
  TASK_SERVER_ENABLED: "task_server_enabled",
  TASK_SERVER_URL: "task_server_url",
  TASK_SYNC_OUTBOX: "task_sync_outbox",
  TELEGRAM_BOT_TOKEN: "telegram_bot_token",
  TELEGRAM_CHAT_IDS: "telegram_chat_ids",
  TELEGRAM_USE_PROXY: "telegram_use_proxy",
  TOOL_PROFILES: "tool_profiles",
  TRANSFORMERS_JS_BACKEND: "transformers_js_backend",
  TRANSFORMERS_JS_DTYPE_STRATEGY: "transformers_js_dtype_strategy",
  TRIGGER_PATTERN: "trigger_pattern",
  USE_PROXY: "use_proxy",
  VAPID_SUBJECT: "vapid_subject",
  VM_BASH_FULL_INTERNET_ACCESS: "vm_bash_full_internet_access",
  VM_BASH_TIMEOUT_SEC: "vm_bash_timeout_sec",
  VM_BOOT_HOST: "vm_boot_host",
  VM_BOOT_MODE: "vm_boot_mode",
  VM_ENGINE: "vm_engine",
  VM_NETWORK_RELAY_URL: "vm_network_relay_url",
  VM_RECIPE_STATE: "vm_recipe_state",
  VM_SOUND_ENABLED: "vm_sound_enabled",
  VM_BLUETOOTH_ENABLED: "vm_bluetooth_enabled",
  VM_BLUETOOTH_SERVICES: "vm_bluetooth_services",
  VM_SERIAL_ENABLED: "vm_serial_enabled",
  VM_USB_ENABLED: "vm_usb_enabled",
  VM_UNKERNEL_ALPINE_MIRROR: "vm_unkernel_alpine_mirror",
  VM_UNKERNEL_ASSET_BASE_URL: "vm_unkernel_asset_base_url",
  VM_UNKERNEL_DATA_DISK_MODE: "vm_unkernel_data_disk_mode",
  VM_UNKERNEL_DATA_DISK_SIZE_GIB: "vm_unkernel_data_disk_size_gib",
  VM_UNKERNEL_DEBIAN_MIRROR: "vm_unkernel_debian_mirror",
  VM_UNKERNEL_DISK_NAMESPACE: "vm_unkernel_disk_namespace",
  VM_UNKERNEL_DISTRO: "vm_unkernel_distro",
  VM_UNKERNEL_GATEWAY_URL: "vm_unkernel_gateway_url",
  VM_UNKERNEL_MEMORY_MIB: "vm_unkernel_memory_mib",
  VM_UNKERNEL_NET_MODE: "vm_unkernel_net_mode",
  VM_UNKERNEL_RELEASE_TAG: "vm_unkernel_release_tag",
  VM_UNKERNEL_WISP_URL: "vm_unkernel_wisp_url",
  VM_LAUNCHER_ALLOW_LIST: "vm_launcher_allow_list",
  VM_X11_BACKDROP: "vm_x11_backdrop",
  VM_X11_ENABLED: "vm_x11_enabled",
  VM_X11_KEYBOARD_LAYOUT: "vm_x11_keyboard_layout",
  VM_X11_KEYBOARD_MODE: "vm_x11_keyboard_mode",
  VM_X11_KEYBOARD_TOGGLE_BUTTON: "vm_x11_keyboard_toggle_button",
  VM_X11_KEYBOARD_TOOLBAR: "vm_x11_keyboard_toolbar",
  VM_X11_TRANSPORT: "vm_x11_transport",
  WEB_SEARCH_PROXY_URL: "web_search_proxy_url",
  WEB_SEARCH_URL: "web_search_url",
  WEB_SEARCH_USE_PROXY: "web_search_use_proxy",
  SEARCH_FILES_MAX_FILE_BYTES: "search_files_max_file_bytes",
  SEARCH_FILES_MAX_FILES_VISITED: "search_files_max_files_visited",
  SEARCH_FILES_SKIP_DIRS: "search_files_skip_dirs",
  SHARED_MODEL_CACHE_DIR_HANDLE: "shared_model_cache_dir_handle",
  SHARED_MODEL_CACHE_MIRROR_ENABLED: "shared_model_cache_mirror_enabled",
  SHARED_MODEL_CACHE_SCOPE: "shared_model_cache_scope",
  SHARED_MODEL_CACHE_URL: "shared_model_cache_url",
};

/** Default dev server host */
export const DEFAULT_DEV_HOST = "localhost";

/** Default dev server IP */
export const DEFAULT_DEV_IP = "127.0.0.1";

/** Default dev server port */
export const DEFAULT_DEV_PORT = 8888;

/** Default maximum number of parallel subagents */
export const DEFAULT_SUBAGENT_MAX_PARALLEL = 5;

/** Default subagent workspace mode */
export const DEFAULT_SUBAGENT_WORKSPACE_MODE = "automatic";

/** Default Prompt API fallback model */
export const DEFAULT_PROMPT_API_FALLBACK_MODEL =
  "onnx-community/Qwen3-0.6B-ONNX";

/** Default Prompt API fallback backend */
export const DEFAULT_PROMPT_API_BACKEND = "auto";

/** Default Prompt API fallback dtype strategy */
export const DEFAULT_PROMPT_API_DTYPE_STRATEGY = "auto";

/** Default Transformers.js model */
export const DEFAULT_TRANSFORMERS_JS_MODEL = "onnx-community/Qwen3-0.6B-ONNX";

/** Default Transformers.js backend */
export const DEFAULT_TRANSFORMERS_JS_BACKEND = "auto";

/** Default Transformers.js dtype strategy */
export const DEFAULT_TRANSFORMERS_JS_DTYPE_STRATEGY = "auto";

/** Default Task Server URL (base path, without /tasks suffix) */
export const DEFAULT_TASK_SERVER_URL = "http://localhost:8888/schedule";

/** Default Task Server Enabled */
export const DEFAULT_TASK_SERVER_ENABLED = false;

/** Default Files Upload Append ULID */
export const DEFAULT_FILES_UPLOAD_APPEND_ULID = false;

/** Default Control Plane Enabled (opt-in) */
export const DEFAULT_CONTROL_PLANE_ENABLED = false;

/** Default Control Plane Transport ("sse" or "websocket") */
export const DEFAULT_CONTROL_PLANE_TRANSPORT = "sse";

/** Default bundled call ringtone audio asset path */
export const DEFAULT_CALL_RINGTONE_ASSET = "assets/audio/ringtone.wav";

/** Default enabled state for local Browser Notifications API call alerts */
export const DEFAULT_CALL_NOTIFICATIONS_ENABLED = true;

/** Default enabled state for audible incoming call ringtone */
export const DEFAULT_CALL_RINGTONE_ENABLED = true;

/** Default enabled state for audible outgoing call ringback tone */
export const DEFAULT_CALL_RINGBACK_ENABLED = true;

/** Default call ringtone volume (0..1) */
export const DEFAULT_CALL_RINGTONE_VOLUME = 0.75;

/** Maximum byte size for custom uploaded call ringtone audio files (2 MB) */
export const MAX_CALL_RINGTONE_FILE_BYTES = 2 * 1024 * 1024;
