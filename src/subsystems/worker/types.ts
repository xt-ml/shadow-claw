import type { ConversationMessage } from "../../content/types.js";
import type { TaskToolCall } from "../../db/types.js";
import type { VMBootMode, VMEngine } from "../../shell/vm.js";
import type {
  VMStageFilesResult,
  VMStagedFileResult,
} from "../../shell/vm-stage-files.js";
import type { X11Transport } from "../../shell/x11-guest-helper.js";
import type { ToastType } from "../../stores/toast.js";
import type { A2UIAnyAgentMessage } from "../../ui/a2ui/types.js";
import type { NormalizedSiteConfigWebVM } from "../../utils/webvm-config.js";
import type { VMKioskStagePayload } from "../../shell/vm-recipe-runner.js";

export type WorkerInbound =
  | {
      type: "ask-user-response";
      payload: { id: string; response: string | null };
    }
  | { type: "cancel"; payload: { groupId: string } }
  | { type: "compact"; payload: CompactPayload }
  | {
      payload: { groupId: string; name: string; input: Record<string, any> };
      type: "execute-direct-tool";
    }
  | {
      type: "execute-task-tools";
      payload: { groupId: string; tools: TaskToolCall[] };
    }
  | {
      type: "execute-skill-tools";
      payload: { groupId: string; skillName: string; tools: TaskToolCall[] };
    }
  | { type: "invoke"; payload: InvokePayload }
  | {
      type: "native-ai-task-response";
      payload: { id: string; response?: unknown; error?: string };
    }
  | {
      type: "set-vm-mode";
      payload: {
        mode?: VMBootMode;
        engine?: VMEngine;
        bootHost?: string;
        networkRelayUrl?: string;
        unkernelAssetBaseUrl?: string;
        soundEnabled?: boolean;
        usbEnabled?: boolean;
        bluetoothEnabled?: boolean;
        serialEnabled?: boolean;
        x11Enabled?: boolean;
        x11Transport?: X11Transport;
        unkernelDiskNamespace?: string;
      };
    }
  | {
      type: "vm-kiosk-start";
      payload: {
        config: NormalizedSiteConfigWebVM;
        groupId?: string;
        forceReprovision?: boolean;
      };
    }
  | { type: "vm-kiosk-relaunch"; payload?: { groupId?: string } }
  | { type: "vm-terminal-close"; payload?: { groupId?: string } }
  | { type: "vm-terminal-input"; payload: { data: string } }
  | { type: "vm-terminal-open"; payload?: { groupId?: string } }
  | { type: "vm-terminal-resize"; payload: { cols: number; rows: number } }
  | {
      type: "vm-apps-request";
      payload: {
        requestId: string;
        action: "list" | "launch" | "icon";
        id?: string;
        icon?: string;
      };
    }
  | {
      type: "vm-stage-files";
      payload: {
        requestId: string;
        groupId?: string;
        stagingDir?: string;
        persistToWorkspace?: boolean;
        maxFileBytes?: number;
        maxTotalBytes?: number;
        maxFilesPerDrop?: number;
        files: Array<{
          name: string;
          buffer: ArrayBuffer;
          mimeType?: string;
        }>;
      };
    }
  | { type: "vm-workspace-flush"; payload?: { groupId?: string } }
  | { type: "vm-workspace-sync"; payload?: { groupId?: string } };

export type WorkerOutbound =
  | {
      type: "ask-user";
      payload: {
        groupId: string;
        id: string;
        options?: string[];
        question: string;
      };
    }
  | { type: "cancel-native-ai-task"; payload: { id: string; groupId?: string } }
  | {
      type: "request-native-ai-task";
      payload: {
        id: string;
        groupId?: string;
        taskType: string;
        input: Record<string, any>;
      };
    }
  | { type: "compact-done"; payload: CompactDonePayload }
  | { type: "error"; payload: ErrorPayload }
  | { type: "manage-tools"; payload: ManageToolsPayload }
  | { type: "model-download-progress"; payload: ModelDownloadProgressPayload }
  | {
      type: "render-component";
      payload: {
        envelope: A2UIAnyAgentMessage;
        groupId: string;
      };
    }
  | {
      type: "open-file";
      payload:
        | OpenFilePayload
        | {
            type: "render-component";
            payload: {
              envelope: A2UIAnyAgentMessage;
              groupId: string;
            };
          };
    }
  | { type: "response"; payload: ResponsePayload }
  | {
      type: "show-toast";
      payload: {
        duration?: number;
        message: string;
        type?: ToastType;
      };
    }
  | { type: "thinking-log"; payload: ThinkingLogEntry }
  | { type: "tool-activity"; payload: ToolActivityPayload }
  | { type: "typing"; payload: TypingPayload }
  | { type: "vm-status"; payload: VMStatusPayload }
  | {
      type: "vm-terminal-closed";
      payload: { ok: true; exited?: boolean; bootMode?: VMBootMode };
    }
  | { type: "vm-terminal-error"; payload: VMTerminalErrorPayload }
  | { type: "vm-terminal-opened"; payload: { ok: true } }
  | { type: "vm-terminal-output"; payload: VMTerminalOutputPayload }
  | { type: "vm-workspace-synced"; payload: { groupId: string } }
  | {
      type: "vm-stage-files-result";
      payload: VMStageFilesResult & {
        requestId: string;
        staged: VMStagedFileResult[];
      };
    }
  | {
      type: "vm-apps-result";
      payload: {
        requestId: string;
        ok: boolean;
        result?: unknown;
        error?: string;
      };
    }
  | { type: "vm-audio-connection"; payload: VMAudioConnectionPayload }
  | { type: "vm-usb-connection"; payload: VMUsbConnectionPayload }
  | { type: "vm-bluetooth-connection"; payload: VMBluetoothConnectionPayload }
  | { type: "vm-serial-connection"; payload: VMSerialConnectionPayload }
  | { type: "vm-kiosk-process-exit"; payload: VMKioskProcessExitPayload }
  | { type: "vm-kiosk-stage"; payload: VMKioskStagePayload }
  | { type: "vm-x11-connection"; payload: VMX11ConnectionPayload }
  | { type: "vm-x11-request"; payload: VMX11RequestPayload };

export interface CompactDonePayload {
  groupId: string;
  summary: string;
}

export interface CompactPayload {
  apiKey: string;
  assistantName: string;
  contextCompression?: boolean;
  contextLimit?: number;
  groupId: string;
  maxTokens: number;
  memory: string;
  messages: ConversationMessage[];
  model: string;
  provider?: any;
  providerHeaders?: Record<string, string>;
  providerRuntimeOverrides?: {
    bedrock_proxy?: {
      authMode?: "provider_chain" | "sso";
      profile?: string;
      region?: string;
    };
    llamafile?: {
      host?: string;
      mode?: "cli" | "server";
      offline?: boolean;
      port?: number;
    };
  };
  reasoning?: {
    effort?: string;
  };
  rateLimitAutoAdapt?: boolean;
  rateLimitCallsPerMinute?: number;
  storageHandle?: any;
  systemPrompt: string;
  streaming?: boolean;
}

export interface ContextUsage {
  contextLimit: number;
  estimatedTokens: number;
  truncatedCount: number;
  usagePercent: number;
}

export interface ErrorPayload {
  error: string;
  groupId: string;
}

export interface InvokePayload {
  apiKey: string;
  assistantName: string;
  contextCompression?: boolean;
  contextLimit?: number;
  enabledTools?: any;
  groupId: string;
  maxIterations?: number;
  maxTokens: number;
  memory: string;
  messages: ConversationMessage[];
  model: string;
  provider?: any;
  baseUrl?: string;
  providerHeaders?: Record<string, string>;
  providerRuntimeOverrides?: {
    bedrock_proxy?: {
      authMode?: "provider_chain" | "sso";
      profile?: string;
      region?: string;
    };
    llamafile?: {
      host?: string;
      mode?: "cli" | "server";
      offline?: boolean;
      port?: number;
    };
  };
  reasoning?: {
    effort?: string;
  };
  rateLimitAutoAdapt?: boolean;
  rateLimitCallsPerMinute?: number;
  storageHandle?: any;
  streaming?: boolean;
  subagentModelSelectionMode?: "automatic" | "manual";
  subagentMaxTokens?: number;
  subagentPinnedModel?: string;
  subagentPinnedProvider?: string;
  /** Automatic-mode profile slots — fast/smart/powerful configured by the user. */
  subagentFastProvider?: string;
  subagentFastModel?: string;
  subagentSmartProvider?: string;
  subagentSmartModel?: string;
  subagentPowerfulProvider?: string;
  subagentPowerfulModel?: string;
  systemPrompt: string;
  workspaceGroupId?: string;
  subagentTask?: boolean;
  verbose?: boolean;
}

export interface ManageToolsPayload {
  action: "enable" | "disable" | "activate_profile";
  profileId?: string;
  toolNames?: string[];
}

export interface ModelDownloadProgressPayload {
  groupId: string;
  message?: string;
  progress: number | null;
  status: "running" | "done" | "error";
}

export interface OpenFilePayload {
  groupId: string;
  path: string;
}

export interface ResponsePayload {
  groupId: string;
  text: string;
}

export interface ThinkingLogEntry {
  groupId: string;
  label: string;
  level: "info" | "api-call" | "tool" | "error";
  message: string;
  timestamp: number;
}

export interface TokenUsage {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  contextLimit: number;
  groupId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ToolActivity {
  status: string;
  tool: string;
}

export interface ToolActivityPayload {
  groupId: string;
  status: string;
  tool: string;
}

export interface ToolResultContentBlock {
  type: "image" | "text";
}

export interface TypingPayload {
  groupId: string;
}

export interface VMStatusPayload {
  bootAttempted: boolean;
  booting: boolean;
  diskMode?: string | null;
  distro?: string | null;
  engine?: VMEngine;
  error: string | null;
  mode?: "ext2" | "9p" | null;
  netMode?: string | null;
  ready: boolean;
  releaseTag?: string | null;
}

export interface VMTerminalErrorPayload {
  error: string;
}

export interface VMTerminalOutputPayload {
  chunk: string;
}

export interface VMAudioConnectionPayload {
  connectionId: string;
  engine: "unkernel" | "v86";
  sampleRate?: number;
  port: MessagePort;
}

export interface VMUsbConnectionPayload {
  connectionId: string;
  engine: "unkernel";
  ports: number;
  port: MessagePort;
}

export interface VMBluetoothConnectionPayload {
  connectionId: string;
  engine: "unkernel";
  address?: string;
  port: MessagePort;
}

export interface VMSerialConnectionPayload {
  connectionId: string;
  engine: "unkernel";
  ports: number;
  port: MessagePort;
}

export interface VMKioskProcessExitPayload {
  recipeId?: string;
  exitCode: number | null;
}

export interface VMX11ConnectionPayload {
  connectionId: string;
  display: number;
  vsockPort: number;
  port: MessagePort;
}

export interface X11WindowSnapshot {
  windowId: number;
  title: string;
  width: number;
  height: number;
  mode: string;
  active: boolean;
}

export interface X11WindowScreenshotData {
  windowId: number;
  title: string;
  width: number;
  height: number;
  capturedWidth: number;
  capturedHeight: number;
  mediaType: "image/png" | "image/jpeg";
  data: string;
}

export interface VMX11RequestPayload {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

export interface VMX11ResponsePayload {
  id: string;
  result?: unknown;
  error?: string;
}

export type X11InteractAction =
  | "click"
  | "double_click"
  | "move"
  | "scroll"
  | "type_text"
  | "key_combo"
  | "close";

export interface X11InteractResult {
  ok: boolean;
  windowId: number;
  title: string;
  action: X11InteractAction;
  detail: string;
}

export interface X11WaitForWindowResult {
  matched: boolean;
  window: X11WindowSnapshot | null;
  windows: X11WindowSnapshot[];
}
