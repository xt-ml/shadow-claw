import {
  ASSISTANT_NAME,
  buildTriggerPattern,
  CONFIG_KEYS,
  CONTEXT_WINDOW_SIZE,
  DB_NAME,
  DB_VERSION,
  getDbName,
  LEGACY_DB_NAME,
  LEGACY_OPFS_ROOT,
  getOpfsRootName,
  DEFAULT_DEV_HOST,
  DEFAULT_DEV_IP,
  DEFAULT_DEV_PORT,
  DEFAULT_FILES_UPLOAD_APPEND_ULID,
  DEFAULT_GROUP_ID,
  DEFAULT_MAX_TOKENS,
  DEFAULT_PROMPT_API_BACKEND,
  DEFAULT_PROMPT_API_DTYPE_STRATEGY,
  DEFAULT_PROMPT_API_FALLBACK_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_TRANSFORMERS_JS_BACKEND,
  DEFAULT_TRANSFORMERS_JS_DTYPE_STRATEGY,
  DEFAULT_VM_BOOT_HOST,
  DEFAULT_VM_BOOT_MODE,
  DEFAULT_VM_SOUND_ENABLED,
  DEFAULT_VM_X11_BACKDROP,
  DEFAULT_VM_X11_ENABLED,
  DEFAULT_VM_X11_TRANSPORT,
  FETCH_MAX_RESPONSE,
  GENERAL_ACCOUNT_PROVIDER_CAPABILITIES,
  getAvailableProviders,
  getDefaultProvider,
  getGeneralAccountProviderCapabilities,
  getModelMaxTokens,
  getOAuthProviderDefinition,
  getProvider,
  getProviderApiKeyConfigKey,
  getProviderAuthCapabilities,
  getProviderTokenAuthScheme,
  LLAMAFILE_PROXY_MODELS_URL,
  LLAMAFILE_PROXY_URL,
  OAUTH_PROVIDER_DEFINITIONS,
  OPFS_ROOT,
  PROCESS_LOOP_INTERVAL,
  PROVIDER_AUTH_CAPABILITIES,
  PROVIDERS,
  SCHEDULER_INTERVAL,
  SHARED_TRANSFORMERS_JS_MODELS,
  TRANSFORMERS_JS_PROXY_MODELS_URL,
  TRANSFORMERS_JS_PROXY_URL,
  TRIGGER_PATTERN,
} from "./config.js";

import { modelRegistry } from "../subsystems/providers/model-registry.js";

describe("config.js", () => {
  beforeEach(() => {
    modelRegistry.models.clear();
  });

  describe("Constants", () => {
    it("should have valid ASSISTANT_NAME", () => {
      expect(ASSISTANT_NAME).toBe("ShadowClaw");
    });

    it("should have valid context window size", () => {
      expect(CONTEXT_WINDOW_SIZE).toBe(50);
    });

    it("should have valid DEFAULT_MAX_TOKENS", () => {
      expect(DEFAULT_MAX_TOKENS).toBe(8192);
    });

    it("should have valid DEFAULT_PROVIDER", () => {
      expect(DEFAULT_PROVIDER).toBe("transformers_js_browser");
    });

    it("should have valid SCHEDULER_INTERVAL", () => {
      expect(SCHEDULER_INTERVAL).toBe(60_000);
    });

    it("should have valid PROCESS_LOOP_INTERVAL", () => {
      expect(PROCESS_LOOP_INTERVAL).toBe(100);
    });

    it("should have FETCH_MAX_RESPONSE set to 100KB to match documentation", () => {
      expect(FETCH_MAX_RESPONSE).toBe(102_400);
    });

    it("should have valid DB_NAME and getDbName() support namespacing", () => {
      expect(LEGACY_DB_NAME).toBe("shadowclaw");
      expect(getDbName()).toBe("shadowclaw");
      expect(DB_NAME).toBe("shadowclaw");

      (window as any).__SHADOWCLAW_DEPLOY_ID__ = "deploy-1";
      expect(getDbName()).toBe("shadowclaw-deploy-1");
      delete (window as any).__SHADOWCLAW_DEPLOY_ID__;
    });

    it("should have valid DB_VERSION", () => {
      expect(DB_VERSION).toBe(2);
    });

    it("should have valid OPFS_ROOT and getOpfsRootName() support namespacing", () => {
      expect(LEGACY_OPFS_ROOT).toBe("shadowclaw");
      expect(getOpfsRootName()).toBe("shadowclaw");
      expect(OPFS_ROOT).toBe("shadowclaw");

      (window as any).__SHADOWCLAW_DEPLOY_ID__ = "deploy-1";
      expect(getOpfsRootName()).toBe("shadowclaw-deploy-1");
      delete (window as any).__SHADOWCLAW_DEPLOY_ID__;
    });

    it("should have valid DEFAULT_GROUP_ID", () => {
      expect(DEFAULT_GROUP_ID).toBe("br:main");
    });

    it("should have valid Llamafile proxy URLs", () => {
      expect(LLAMAFILE_PROXY_URL).toBe(
        "http://localhost:8888/llamafile-proxy/chat/completions",
      );
      expect(LLAMAFILE_PROXY_MODELS_URL).toBe(
        "http://localhost:8888/llamafile-proxy/models",
      );
    });

    it("should have valid DEFAULT_DEV_HOST", () => {
      expect(DEFAULT_DEV_HOST).toBe("localhost");
    });

    it("should have valid DEFAULT_DEV_IP", () => {
      expect(DEFAULT_DEV_IP).toBe("127.0.0.1");
    });

    it("should have valid DEFAULT_DEV_PORT", () => {
      expect(DEFAULT_DEV_PORT).toBe(8888);
    });

    it("should have valid DEFAULT_VM_BOOT_HOST", () => {
      expect(DEFAULT_VM_BOOT_HOST).toBe("https://xt-ml.github.io/v86/");
    });

    it("should have valid DEFAULT_PROMPT_API_FALLBACK_MODEL", () => {
      expect(DEFAULT_PROMPT_API_FALLBACK_MODEL).toBe(
        "onnx-community/Qwen3-0.6B-ONNX",
      );
    });

    it("should have valid DEFAULT_PROMPT_API_BACKEND and DEFAULT_PROMPT_API_DTYPE_STRATEGY", () => {
      expect(DEFAULT_PROMPT_API_BACKEND).toBe("auto");
      expect(DEFAULT_PROMPT_API_DTYPE_STRATEGY).toBe("auto");
    });

    it("should have valid DEFAULT_TRANSFORMERS_JS_BACKEND and DEFAULT_TRANSFORMERS_JS_DTYPE_STRATEGY", () => {
      expect(DEFAULT_TRANSFORMERS_JS_BACKEND).toBe("auto");
      expect(DEFAULT_TRANSFORMERS_JS_DTYPE_STRATEGY).toBe("auto");
    });

    it("should have valid DEFAULT_FILES_UPLOAD_APPEND_ULID", () => {
      expect(DEFAULT_FILES_UPLOAD_APPEND_ULID).toBe(false);
    });
  });

  describe("buildTriggerPattern", () => {
    it("should create a pattern that matches @name at start of message", () => {
      const pattern = buildTriggerPattern("ShadowClaw");
      expect(pattern.test("@ShadowClaw hello")).toBe(true);
    });

    it("should create a pattern that matches @name with space prefix", () => {
      const pattern = buildTriggerPattern("ShadowClaw");
      expect(pattern.test("hey @ShadowClaw what's up")).toBe(true);
    });

    it("should be case-insensitive", () => {
      const pattern = buildTriggerPattern("ShadowClaw");
      expect(pattern.test("@shadowclaw")).toBe(true);
      expect(pattern.test("@ShadowClaw")).toBe(true);
    });

    it("should escape special regex characters", () => {
      const pattern = buildTriggerPattern("ro.ver");
      expect(pattern.test("@ro.ver")).toBe(true);
      expect(pattern.test("@rolver")).toBe(false); // . should be literal
    });

    it("should not match @name as part of a longer word", () => {
      const pattern = buildTriggerPattern("ShadowClaw");
      expect(pattern.test("@ShadowClaws")).toBe(false); // word boundary enforced
    });

    it("TRIGGER_PATTERN should be a valid regex", () => {
      expect(TRIGGER_PATTERN).toBeInstanceOf(RegExp);
      expect(TRIGGER_PATTERN.test("@ShadowClaw")).toBe(true);
    });
  });

  describe("PROVIDERS", () => {
    it("should have openrouter provider", () => {
      expect(PROVIDERS.openrouter).toBeDefined();
    });

    it("should have prompt api provider", () => {
      expect(PROVIDERS.prompt_api).toBeDefined();
    });

    it("should have llamafile provider", () => {
      expect(PROVIDERS.llamafile).toBeDefined();
    });

    it("should have agentfile provider", () => {
      expect(PROVIDERS.agentfile).toBeDefined();
    });

    it("should have transformers js local provider", () => {
      expect(PROVIDERS.transformers_js_local).toBeDefined();
    });

    it("openrouter should have required fields", () => {
      const provider = PROVIDERS.openrouter;
      expect(provider.id).toBe("openrouter");
      expect(provider.name).toBe("OpenRouter");
      expect(provider.baseUrl).toBeDefined();
      expect(provider.format).toBe("openai");
      expect(provider.apiKeyHeader).toBe("Authorization");
      expect(provider.apiKeyHeaderFormat).toBe("Bearer {key}");
      expect(provider.headers).toBeDefined();
      expect(provider.defaultModel).toBeDefined();
      expect(provider.reasoningParam).toBe("reasoning");
    });

    it("should declare reasoning transport modes for adaptive-thinking providers", () => {
      expect(PROVIDERS.bedrock_proxy.reasoningParam).toBe("thinking");
      expect(PROVIDERS.gemini_proxy.reasoningParam).toBe("thinkingConfig");
      expect(PROVIDERS.vertex_ai.reasoningParam).toBe("thinkingConfig");
    });

    it("bedrock_proxy should use claude-sonnet-5 default model", () => {
      expect(PROVIDERS.bedrock_proxy.defaultModel).toBe(
        "anthropic.claude-sonnet-5-v1:0",
      );
    });

    it("llamafile provider should have required fields", () => {
      const provider = PROVIDERS.llamafile;
      expect(provider.id).toBe("llamafile");
      expect(provider.name).toBe("Llamafile (Local Proxy)");
      expect(provider.baseUrl).toBe(LLAMAFILE_PROXY_URL);
      expect(provider.modelsUrl).toBe(LLAMAFILE_PROXY_MODELS_URL);
      expect(provider.format).toBe("openai");
      expect(provider.requiresApiKey).toBe(false);
      expect(provider.supportsStreaming).toBe(true);
    });

    it("agentfile provider should have required fields", () => {
      const provider = PROVIDERS.agentfile;
      expect(provider.id).toBe("agentfile");
      expect(provider.name).toBe("Agentfile (Local Binary)");
      expect(provider.baseUrl).toBeDefined();
      expect(provider.modelsUrl).toBeDefined();
      expect(provider.format).toBe("openai");
      expect(provider.requiresApiKey).toBe(false);
      expect(provider.supportsStreaming).toBe(true);
    });

    it("transformers js local provider should have required fields", () => {
      const provider = PROVIDERS.transformers_js_local;
      expect(provider.id).toBe("transformers_js_local");
      expect(provider.name).toBe("Transformers.js (Local Proxy)");
      expect(provider.baseUrl).toBe(TRANSFORMERS_JS_PROXY_URL);
      expect(provider.modelsUrl).toBe(TRANSFORMERS_JS_PROXY_MODELS_URL);
      expect(provider.format).toBe("openai");
      expect(provider.requiresApiKey).toBe(false);
      expect(provider.defaultModel).toBe("onnx-community/Qwen3-0.6B-ONNX");
      expect(provider.models).toEqual(SHARED_TRANSFORMERS_JS_MODELS);
    });

    it("transformers js browser provider should have required fields", () => {
      const provider = PROVIDERS.transformers_js_browser;
      expect(provider.id).toBe("transformers_js_browser");
      expect(provider.name).toBe("Transformers.js (Browser)");
      expect(provider.format).toBe("transformers_js");
      expect(provider.requiresApiKey).toBe(false);
      expect(provider.defaultModel).toBe("onnx-community/Qwen3-0.6B-ONNX");
      expect(provider.models).toEqual(SHARED_TRANSFORMERS_JS_MODELS);
    });

    it("exports SHARED_TRANSFORMERS_JS_MODELS as a non-empty ONNX baseline shared across transformers.js providers", () => {
      expect(Array.isArray(SHARED_TRANSFORMERS_JS_MODELS)).toBe(true);
      expect(SHARED_TRANSFORMERS_JS_MODELS.length).toBeGreaterThan(0);
      expect(SHARED_TRANSFORMERS_JS_MODELS).toContain(
        "onnx-community/Qwen3-0.6B-ONNX",
      );
      expect(PROVIDERS.transformers_js_local.models).toEqual(
        SHARED_TRANSFORMERS_JS_MODELS,
      );
      expect(PROVIDERS.transformers_js_browser.models).toEqual(
        SHARED_TRANSFORMERS_JS_MODELS,
      );
    });

    it("litert_lm_browser should configure HuggingFace litert-community modelsUrl and static baseline models", () => {
      const provider = PROVIDERS.litert_lm_browser;
      expect(provider.id).toBe("litert_lm_browser");
      expect(provider.modelsUrl).toBe(
        "https://huggingface.co/api/models?author=litert-community",
      );
      expect(provider.models).toEqual([
        "litert-community/gemma-4-E2B-it-litert-lm",
        "litert-community/gemma-4-E4B-it-litert-lm",
      ]);
    });

    it("uses current-generation defaultModel pins for gemini_proxy and huggingface", () => {
      expect(PROVIDERS.gemini_proxy.defaultModel).toBe("gemini-2.5-flash");
      expect(PROVIDERS.huggingface.defaultModel).toBe(
        "meta-llama/Llama-3.3-70B-Instruct",
      );
    });

    it("prompt api provider should be keyless and experimental", () => {
      const provider = PROVIDERS.prompt_api;
      expect(provider.id).toBe("prompt_api");
      expect(provider.format).toBe("prompt_api");
      expect(provider.requiresApiKey).toBe(false);
      expect(Array.isArray(provider.models)).toBe(true);
      expect(provider.defaultModel).toBe("browser-built-in");
      expect(provider.models).toEqual(["browser-built-in"]);
    });

    describe("supportsStreaming", () => {
      it("every provider should explicitly declare supportsStreaming", () => {
        for (const [_id, config] of Object.entries(PROVIDERS)) {
          expect(typeof config.supportsStreaming).toBe("boolean");
        }
      });

      it("openrouter should support streaming (native SSE endpoint)", () => {
        expect(PROVIDERS.openrouter.supportsStreaming).toBe(true);
      });

      it("bedrock_proxy should support streaming (InvokeModelWithResponseStreamCommand)", () => {
        expect(PROVIDERS.bedrock_proxy.supportsStreaming).toBe(true);
      });

      it("prompt_api should NOT support streaming via SSE (uses dedicated path)", () => {
        expect(PROVIDERS.prompt_api.supportsStreaming).toBe(false);
      });

      it("llamafile should support streaming (CLI SSE adaptation or SERVER passthrough)", () => {
        expect(PROVIDERS.llamafile.supportsStreaming).toBe(true);
      });

      it("transformers_js_local should support streaming via SSE", () => {
        expect(PROVIDERS.transformers_js_local.supportsStreaming).toBe(true);
      });
    });
  });

  describe("PROVIDER_AUTH_CAPABILITIES", () => {
    it("should expose dual-mode auth for GitHub", () => {
      const github = PROVIDER_AUTH_CAPABILITIES.github;
      expect(github).toBeDefined();
      expect(github.modes).toContain("oauth");
      expect(github.modes).toContain("token");
      expect(github.defaultMode).toBe("oauth");
    });

    it("should return capability metadata for known provider IDs", () => {
      const caps = getProviderAuthCapabilities("gitlab");
      expect(caps).toBeDefined();
      expect(caps?.providerId).toBe("gitlab");
      expect(caps?.modes).toEqual(["oauth", "token"]);
    });

    it("should return null for unknown capability provider IDs", () => {
      expect(getProviderAuthCapabilities("unknown")).toBeNull();
    });
  });

  describe("GENERAL_ACCOUNT_PROVIDER_CAPABILITIES", () => {
    it("should expose a single capability object per provider", () => {
      const github = GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.github;
      expect(github).toBeDefined();
      expect(github.providerId).toBe("github");
      expect(github.tokenAuth.token.headerName).toBe("Authorization");
      expect(github.oauth?.authorizeUrl).toContain("github.com");
    });

    it("should include additional pre-configured providers for future onboarding", () => {
      expect(GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.atlassian).toBeDefined();
      expect(GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.slack).toBeDefined();
      expect(GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.linear).toBeDefined();
    });

    it("should expose Figma OAuth as basic-header client auth", () => {
      const figma = GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.figma;
      expect(figma.oauth?.clientAuthMethod).toBe("basic_header");
      expect(figma.oauth?.scopeSeparator).toBe("space");
    });

    it("should include service/auth taxonomy for custom MCP", () => {
      const customMcp = GENERAL_ACCOUNT_PROVIDER_CAPABILITIES.custom_mcp;
      expect(customMcp.serviceTypes).toContain("mcp_remote");
      expect(customMcp.serviceTypes).toContain("webmcp_local");
      expect(customMcp.authTypes).toContain("oauth");
      expect(customMcp.authTypes).toContain("token");
      expect(customMcp.authTypes).toContain("ssh_key");
    });

    it("should return unified capability metadata by provider ID", () => {
      const provider = getGeneralAccountProviderCapabilities("slack");
      expect(provider).toBeDefined();
      expect(provider?.providerId).toBe("slack");
      expect(provider?.oauth?.tokenUrl).toContain("slack.com");
    });

    it("should return null for unknown unified capability provider IDs", () => {
      expect(getGeneralAccountProviderCapabilities("unknown")).toBeNull();
    });

    it("should resolve service-type specific auth scheme for azure devops git remote", () => {
      const scheme = getProviderTokenAuthScheme(
        "azure_devops",
        "token",
        "git_remote",
      );

      expect(scheme).toEqual({
        headerName: "Authorization",
        headerPrefix: "Basic ",
      });
    });

    it("should fall back to default auth scheme when service type override is absent", () => {
      const scheme = getProviderTokenAuthScheme("github", "token", "http_api");
      expect(scheme).toEqual({
        headerName: "Authorization",
        headerPrefix: "token ",
      });
    });
  });

  describe("OAUTH_PROVIDER_DEFINITIONS", () => {
    it("should include GitHub OAuth endpoints", () => {
      const github = OAUTH_PROVIDER_DEFINITIONS.github;
      expect(github).toBeDefined();
      expect(github.authorizeUrl).toContain("github.com");
      expect(github.tokenUrl).toContain("github.com");
      expect(github.usePkce).toBe(true);
    });

    it("should return OAuth provider definition by ID", () => {
      const provider = getOAuthProviderDefinition("google");
      expect(provider).toBeDefined();
      expect(provider?.id).toBe("google");
      expect(provider?.authorizeUrl).toContain("accounts.google.com");
    });

    it("should return null for unknown OAuth provider IDs", () => {
      expect(getOAuthProviderDefinition("unknown")).toBeNull();
    });

    it("should not force default scopes for Figma", () => {
      const figma = getOAuthProviderDefinition("figma");
      expect(figma).toBeDefined();
      expect(figma?.defaultScopes).toEqual([]);
      expect(figma?.clientAuthMethod).toBe("basic_header");
      expect(figma?.scopeSeparator).toBe("space");
    });

    it("should include Yahoo Mail OAuth endpoints", () => {
      const yahoo = getOAuthProviderDefinition("yahoo_mail");
      expect(yahoo).toBeDefined();
      expect(yahoo?.authorizeUrl).toContain("api.login.yahoo.com");
      expect(yahoo?.tokenUrl).toContain("api.login.yahoo.com");
      expect(yahoo?.defaultScopes).toEqual(["mail-r", "mail-w"]);
    });
  });

  describe("CONFIG_KEYS", () => {
    it("should define all required config keys", () => {
      expect(CONFIG_KEYS.API_KEY).toBe("api_key");
      expect(CONFIG_KEYS.ASSISTANT_NAME).toBe("assistant_name");
      expect(CONFIG_KEYS.BEDROCK_AUTH_MODE).toBe("bedrock_auth_mode");
      expect(CONFIG_KEYS.BEDROCK_PROFILE_FALLBACK).toBe(
        "bedrock_profile_fallback",
      );
      expect(CONFIG_KEYS.BEDROCK_REGION_FALLBACK).toBe(
        "bedrock_region_fallback",
      );
      expect(CONFIG_KEYS.CHANNEL_ENABLED_PREFIX).toBe("channel_enabled:");
      expect(CONFIG_KEYS.CHAT_INPUT_AREA_HEIGHT).toBe("chat_input_area_height");
      expect(CONFIG_KEYS.ENABLED_TOOLS).toBe("enabled_tools");
      expect(CONFIG_KEYS.FILES_UPLOAD_APPEND_ULID).toBe(
        "files_upload_append_ulid",
      );
      expect(CONFIG_KEYS.GIT_AUTHOR_EMAIL).toBe("git_author_email");
      expect(CONFIG_KEYS.GIT_AUTHOR_NAME).toBe("git_author_name");
      expect(CONFIG_KEYS.GIT_CORS_PROXY).toBe("git_cors_proxy");
      expect(CONFIG_KEYS.GIT_TOKEN).toBe("git_token");
      expect(CONFIG_KEYS.IMESSAGE_API_KEY).toBe("imessage_api_key");
      expect(CONFIG_KEYS.IMESSAGE_CHAT_IDS).toBe("imessage_chat_ids");
      expect(CONFIG_KEYS.IMESSAGE_SERVER_URL).toBe("imessage_server_url");
      expect(CONFIG_KEYS.INTEGRATION_CONNECTIONS).toBe(
        "integration_connections",
      );
      expect(CONFIG_KEYS.MARKDOWN_FRONTMATTER_CHAT).toBe(
        "markdown_frontmatter_chat",
      );
      expect(CONFIG_KEYS.MARKDOWN_FRONTMATTER_FILE_VIEWER).toBe(
        "markdown_frontmatter_file_viewer",
      );
      expect(CONFIG_KEYS.MARKDOWN_FRONTMATTER_PAGES).toBe(
        "markdown_frontmatter_pages",
      );
      expect(CONFIG_KEYS.MARKDOWN_FRONTMATTER_TASKS).toBe(
        "markdown_frontmatter_tasks",
      );
      expect(CONFIG_KEYS.LLAMAFILE_HOST).toBe("llamafile_host");
      expect(CONFIG_KEYS.LLAMAFILE_MODE).toBe("llamafile_mode");
      expect(CONFIG_KEYS.LLAMAFILE_OFFLINE).toBe("llamafile_offline");
      expect(CONFIG_KEYS.LLAMAFILE_PORT).toBe("llamafile_port");
      expect(CONFIG_KEYS.MAX_TOKENS).toBe("max_tokens");
      expect(CONFIG_KEYS.MODEL).toBe("model");
      expect(CONFIG_KEYS.PAGES_AUTO_REFRESH_INTERVAL).toBe(
        "pages_auto_refresh_interval",
      );
      expect(CONFIG_KEYS.PASSPHRASE_SALT).toBe("passphrase_salt");
      expect(CONFIG_KEYS.PASSPHRASE_VERIFY).toBe("passphrase_verify");
      expect(CONFIG_KEYS.PROMPT_API_BACKEND).toBe("prompt_api_backend");
      expect(CONFIG_KEYS.PROMPT_API_DTYPE_STRATEGY).toBe(
        "prompt_api_dtype_strategy",
      );
      expect(CONFIG_KEYS.PROMPT_API_FALLBACK_MODEL).toBe(
        "prompt_api_fallback_model",
      );
      expect(CONFIG_KEYS.PROVIDER).toBe("provider");
      expect(CONFIG_KEYS.RATE_LIMIT_AUTO_ADAPT).toBe("rate_limit_auto_adapt");
      expect(CONFIG_KEYS.RATE_LIMIT_CALLS_PER_MINUTE).toBe(
        "rate_limit_calls_per_minute",
      );
      expect(CONFIG_KEYS.REMOTE_MCP_CONNECTIONS).toBe("remote_mcp_connections");
      expect(CONFIG_KEYS.SERVICE_ACCOUNTS).toBe("service_accounts");
      expect(CONFIG_KEYS.SERVICE_DEFAULT_ACCOUNT).toBe(
        "service_default_account",
      );
      expect(CONFIG_KEYS.SIDEBAR_PAGES_HIDDEN).toBe("sidebar_pages_hidden");
      expect(CONFIG_KEYS.SIDEBAR_WIDTH).toBe("sidebar_width");
      expect(CONFIG_KEYS.STATIC_MAIN_SITE_SEEDED).toBe(
        "static_main_site_seeded",
      );
      expect(CONFIG_KEYS.STORAGE_HANDLE).toBe("storage_handle");
      expect(CONFIG_KEYS.SUBSCRIBER_ID).toBe("subscriber_id");
      expect((CONFIG_KEYS as any).TASK_SYNC_OUTBOX).toBe("task_sync_outbox");
      expect(CONFIG_KEYS.TELEGRAM_BOT_TOKEN).toBe("telegram_bot_token");
      expect(CONFIG_KEYS.TELEGRAM_CHAT_IDS).toBe("telegram_chat_ids");
      expect(CONFIG_KEYS.TELEGRAM_USE_PROXY).toBe("telegram_use_proxy");
      expect(CONFIG_KEYS.TRIGGER_PATTERN).toBe("trigger_pattern");
      expect(CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS).toBe(
        "vm_bash_full_internet_access",
      );
      expect(CONFIG_KEYS.VM_BASH_TIMEOUT_SEC).toBe("vm_bash_timeout_sec");
      expect(CONFIG_KEYS.VM_BOOT_HOST).toBe("vm_boot_host");
      expect(CONFIG_KEYS.VM_BOOT_MODE).toBe("vm_boot_mode");
      expect(DEFAULT_VM_BOOT_MODE).toBe("disabled");
      expect(CONFIG_KEYS.VM_ENGINE).toBe("vm_engine");
      expect(CONFIG_KEYS.VM_NETWORK_RELAY_URL).toBe("vm_network_relay_url");
      expect(CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL).toBe(
        "vm_unkernel_asset_base_url",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR).toBe(
        "vm_unkernel_alpine_mirror",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE).toBe(
        "vm_unkernel_data_disk_mode",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB).toBe(
        "vm_unkernel_data_disk_size_gib",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR).toBe(
        "vm_unkernel_debian_mirror",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_DISTRO).toBe("vm_unkernel_distro");
      expect(CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL).toBe(
        "vm_unkernel_gateway_url",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB).toBe("vm_unkernel_memory_mib");
      expect(CONFIG_KEYS.VM_UNKERNEL_NET_MODE).toBe("vm_unkernel_net_mode");
      expect(CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG).toBe(
        "vm_unkernel_release_tag",
      );
      expect(CONFIG_KEYS.VM_UNKERNEL_WISP_URL).toBe("vm_unkernel_wisp_url");
      expect(CONFIG_KEYS.VM_SOUND_ENABLED).toBe("vm_sound_enabled");
      expect(DEFAULT_VM_SOUND_ENABLED).toBe(true);
      expect(CONFIG_KEYS.VM_X11_BACKDROP).toBe("vm_x11_backdrop");
      expect(DEFAULT_VM_X11_BACKDROP).toBe(false);
      expect(CONFIG_KEYS.VM_X11_ENABLED).toBe("vm_x11_enabled");
      expect(DEFAULT_VM_X11_ENABLED).toBe(true);
      expect(CONFIG_KEYS.VM_X11_KEYBOARD_LAYOUT).toBe("vm_x11_keyboard_layout");
      expect(CONFIG_KEYS.VM_X11_KEYBOARD_MODE).toBe("vm_x11_keyboard_mode");
      expect(CONFIG_KEYS.VM_X11_KEYBOARD_TOGGLE_BUTTON).toBe(
        "vm_x11_keyboard_toggle_button",
      );
      expect(CONFIG_KEYS.VM_X11_KEYBOARD_TOOLBAR).toBe(
        "vm_x11_keyboard_toolbar",
      );
      expect(CONFIG_KEYS.VM_X11_TRANSPORT).toBe("vm_x11_transport");
      expect(DEFAULT_VM_X11_TRANSPORT).toBe("tcp");
    });

    it("should include STREAMING_ENABLED config key", () => {
      expect(CONFIG_KEYS.STREAMING_ENABLED).toBe("streaming_enabled");
    });

    it("should include LAST_ACTIVE_GROUP config key", () => {
      expect(CONFIG_KEYS.LAST_ACTIVE_GROUP).toBe("last_active_group");
    });
  });

  describe("getProvider", () => {
    it("should return provider config by ID", () => {
      const provider = getProvider("openrouter");
      expect(provider).toBeDefined();
      expect(provider!.id).toBe("openrouter");
    });

    it("should return null for unknown provider ID", () => {
      const provider = getProvider("nonexistent");
      expect(provider).toBeNull();
    });

    it("should return null for undefined provider ID", () => {
      const provider = getProvider(undefined as any);
      expect(provider).toBeNull();
    });

    it("should override openrouter baseUrl when OPENROUTER_BASE_URL env var is set", () => {
      const original = process.env.OPENROUTER_BASE_URL;
      try {
        process.env.OPENROUTER_BASE_URL =
          "http://127.0.0.1:9999/v1/chat/completions";
        const provider = getProvider("openrouter");
        expect(provider).toBeDefined();
        expect(provider!.baseUrl).toBe(
          "http://127.0.0.1:9999/v1/chat/completions",
        );
      } finally {
        if (original === undefined) {
          delete process.env.OPENROUTER_BASE_URL;
        } else {
          process.env.OPENROUTER_BASE_URL = original;
        }
      }
    });

    it("should override huggingface baseUrl when HUGGINGFACE_BASE_URL env var is set", () => {
      const original = process.env.HUGGINGFACE_BASE_URL;
      try {
        process.env.HUGGINGFACE_BASE_URL =
          "http://127.0.0.1:8888/v1/chat/completions";
        const provider = getProvider("huggingface");
        expect(provider).toBeDefined();
        expect(provider!.baseUrl).toBe(
          "http://127.0.0.1:8888/v1/chat/completions",
        );
      } finally {
        if (original === undefined) {
          delete process.env.HUGGINGFACE_BASE_URL;
        } else {
          process.env.HUGGINGFACE_BASE_URL = original;
        }
      }
    });
  });

  describe("getDefaultProvider", () => {
    it("should return the default provider configuration", () => {
      const provider = getDefaultProvider();
      expect(provider).toBeDefined();
      expect(provider.id).toBe(DEFAULT_PROVIDER);
    });

    it("default provider should be valid transformers_js_browser config", () => {
      const provider = getDefaultProvider();
      expect(provider.name).toBe("Transformers.js (Browser)");
      expect(provider.format).toBe("transformers_js");
    });
  });

  describe("getAvailableProviders", () => {
    it("should return array of provider IDs", () => {
      const providers = getAvailableProviders();
      expect(Array.isArray(providers)).toBe(true);
      expect(providers.length).toBeGreaterThan(0);
    });

    it("should include openrouter in available providers", () => {
      const providers = getAvailableProviders();
      expect(providers).toContain("openrouter");
    });

    it("should include prompt api in available providers", () => {
      const providers = getAvailableProviders();
      expect(providers).toContain("prompt_api");
    });

    it("should include llamafile in available providers", () => {
      const providers = getAvailableProviders();
      expect(providers).toContain("llamafile");
    });

    it("should include transformers js local in available providers", () => {
      const providers = getAvailableProviders();
      expect(providers).toContain("transformers_js_local");
    });

    it("should return only string IDs", () => {
      const providers = getAvailableProviders();
      providers.forEach((id) => {
        expect(typeof id).toBe("string");
      });
    });
  });

  describe("getProviderApiKeyConfigKey", () => {
    it("should return a provider-scoped API key config key", () => {
      expect(getProviderApiKeyConfigKey("openrouter")).toBe(
        "api_key:openrouter",
      );
    });
  });

  describe("getModelMaxTokens", () => {
    it.each([
      ["anthropic.claude-fable-5", 128000],
      ["anthropic.claude-opus-5", 128000],
      ["anthropic.claude-sonnet-5", 128000],
      ["global.claude-fable-5", 128000],
      ["global.claude-opus-5", 128000],
      ["global.claude-sonnet-5", 128000],
      ["us.claude-fable-5", 128000],
      ["us.claude-opus-5", 128000],
      ["us.claude-sonnet-5", 128000],
    ])("resolves %s to %d max output tokens", (modelId, expected) => {
      expect(getModelMaxTokens(modelId as string)).toBe(expected);
    });

    it("should return 128000 for Claude Opus 4.x models", () => {
      expect(getModelMaxTokens("anthropic.claude-opus-4-6-v1")).toBe(128000);
      expect(getModelMaxTokens("claude-opus-4-6")).toBe(128000);
      expect(getModelMaxTokens("anthropic/claude-opus-4-6")).toBe(128000);
      // claude-opus-4-8 must match its own entry before the opus-4 catch-all
      expect(getModelMaxTokens("anthropic.claude-opus-4-8-v1:0")).toBe(128000);
      expect(getModelMaxTokens("claude-opus-4-8")).toBe(128000);
    });

    it("should return 128000 for Claude Opus 5 models", () => {
      expect(getModelMaxTokens("anthropic.claude-opus-5")).toBe(128000);
      expect(getModelMaxTokens("global.claude-opus-5")).toBe(128000);
      expect(getModelMaxTokens("us.claude-opus-5")).toBe(128000);
    });

    it("should return 128000 for Claude Fable 5 models", () => {
      expect(getModelMaxTokens("anthropic.claude-fable-5-v1:0")).toBe(128000);
      expect(getModelMaxTokens("claude-fable-5")).toBe(128000);
      expect(getModelMaxTokens("anthropic/claude-fable-5")).toBe(128000);
    });

    it("resolves output tokens for GPT-6 Astra, Sol, and Luna", () => {
      expect(getModelMaxTokens("gpt-6-astra")).toBe(128000);
      expect(getModelMaxTokens("openai/gpt-6-astra")).toBe(128000);
      expect(getModelMaxTokens("astra")).toBe(128000);
      expect(getModelMaxTokens("gpt-6-sol")).toBe(128000);
      expect(getModelMaxTokens("gpt-6-luna")).toBe(64000);
      expect(getModelMaxTokens("gpt-6")).toBe(128000);
    });

    it("resolves output tokens for Claude Fable and Mythos families", () => {
      expect(getModelMaxTokens("claude-fable-5")).toBe(128000);
      expect(getModelMaxTokens("claude-fable-5.1")).toBe(128000);
      expect(getModelMaxTokens("claude-fable")).toBe(128000);
      expect(getModelMaxTokens("claude-mythos-5")).toBe(128000);
      expect(getModelMaxTokens("claude-mythos")).toBe(128000);
    });

    it("resolves output tokens for Gemini 2.5 and 3.x families", () => {
      expect(getModelMaxTokens("gemini-3.5-pro")).toBe(65536);
      expect(getModelMaxTokens("gemini-3.5-flash")).toBe(65536);
      expect(getModelMaxTokens("gemini-2.5-pro")).toBe(65536);
      expect(getModelMaxTokens("gemini-2.5-flash")).toBe(65536);
    });

    it("should return 128000 for Claude Sonnet 5 models", () => {
      expect(getModelMaxTokens("anthropic.claude-sonnet-5-v1:0")).toBe(128000);
      expect(getModelMaxTokens("claude-sonnet-5")).toBe(128000);
      expect(getModelMaxTokens("anthropic/claude-sonnet-5")).toBe(128000);
    });

    it("should return 64000 for Claude Sonnet 4.x models", () => {
      expect(getModelMaxTokens("anthropic.claude-sonnet-4-6-v1:0")).toBe(64000);
      expect(getModelMaxTokens("claude-sonnet-4-6")).toBe(64000);
      expect(getModelMaxTokens("anthropic/claude-sonnet-4-6")).toBe(64000);
    });

    it("should return 64000 for Claude Haiku 4.x models", () => {
      expect(
        getModelMaxTokens("anthropic.claude-haiku-4-5-20251001-v1:0"),
      ).toBe(64000);
      expect(getModelMaxTokens("claude-haiku-4-5")).toBe(64000);
    });

    it("should return 8192 for Claude 3.5 models", () => {
      expect(getModelMaxTokens("anthropic/claude-3-5-sonnet")).toBe(8192);
      expect(getModelMaxTokens("claude-3-5-haiku")).toBe(8192);
    });

    it("should return 4096 for Claude 3 models", () => {
      expect(getModelMaxTokens("anthropic/claude-3-opus")).toBe(4096);
      expect(getModelMaxTokens("claude-3-haiku")).toBe(4096);
    });

    it("should return 16384 for GPT-4o models", () => {
      expect(getModelMaxTokens("gpt-4o")).toBe(16384);
      expect(getModelMaxTokens("gpt-4o-mini")).toBe(16384);
    });

    it("should return 32768 for GPT-4.1 models (must not fall through to gpt-4 catch-all)", () => {
      expect(getModelMaxTokens("gpt-4.1")).toBe(32768);
      expect(getModelMaxTokens("gpt-4.1-mini")).toBe(32768);
      expect(getModelMaxTokens("openai/gpt-4.1")).toBe(32768);
    });

    it("should return 4096 for GPT-4-turbo models", () => {
      expect(getModelMaxTokens("gpt-4-turbo")).toBe(4096);
    });

    it("should return 8192 for GPT-4 models", () => {
      expect(getModelMaxTokens("gpt-4")).toBe(8192);
    });

    it("should return DEFAULT_MAX_TOKENS for unknown models", () => {
      expect(getModelMaxTokens("some-unknown-model")).toBe(DEFAULT_MAX_TOKENS);
    });

    it("should return 4096 for browser-built-in model", () => {
      expect(getModelMaxTokens("browser-built-in")).toBe(4096);
    });

    it("should return correct limits for ONNX community models", () => {
      expect(getModelMaxTokens("onnx-community/gemma-3-1b-it-ONNX-GQA")).toBe(
        32768,
      );
      expect(getModelMaxTokens("onnx-community/gemma-3-1b-it-ONNX")).toBe(
        32768,
      );
      expect(getModelMaxTokens("onnx-community/Qwen3-0.6B-ONNX")).toBe(32768);
      expect(
        getModelMaxTokens("onnx-community/Llama-3.2-1B-Instruct-ONNX"),
      ).toBe(32768);
      expect(getModelMaxTokens("onnx-community/Phi-4-mini-instruct-ONNX")).toBe(
        16384,
      );
      expect(getModelMaxTokens("HuggingFaceTB/SmolLM3-3B-ONNX")).toBe(8192);
      expect(
        getModelMaxTokens("onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX"),
      ).toBe(32768);
    });

    it("should return DEFAULT_MAX_TOKENS for empty/null model", () => {
      expect(getModelMaxTokens("")).toBe(DEFAULT_MAX_TOKENS);
      expect(getModelMaxTokens(null as any)).toBe(DEFAULT_MAX_TOKENS);
      expect(getModelMaxTokens(undefined as any)).toBe(DEFAULT_MAX_TOKENS);
    });

    it("should keep generous dynamic limits for hosted model IDs", () => {
      modelRegistry.registerModelInfo("openai/gpt-4.1", {
        contextWindow: 128000,
        maxOutput: null,
      });

      expect(getModelMaxTokens("openai/gpt-4.1")).toBe(64000);
    });
  });
});
