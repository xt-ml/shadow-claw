import type { ToolDefinition } from "./types.js";

export const vm_status: ToolDefinition = {
  name: "vm_status",
  description:
    "Inspect the current shell and WebVM execution environment without booting the VM or mutating state. " +
    "Reports whether bash currently executes in Unkernel (Alpine or Debian Linux aarch64), v86 (Alpine Linux x86), " +
    "the JavaScript shell emulator (just-bash), or host-native headless mode, along with VM readiness, " +
    "workspace path, network/internet access, disk persistence, and X11 GUI forwarding configuration.",
  input_schema: {
    type: "object",
    properties: {},
  },
  output_schema: {
    type: "object",
    properties: {
      runtime: {
        type: "string",
        enum: ["unkernel", "v86", "just-bash", "headless"],
        description: "Active execution backend used by the bash tool.",
      },
      arch: {
        type: "string",
        enum: ["aarch64", "x86", "js-sandbox", "host"],
        description: "Guest or sandbox architecture.",
      },
      distro: {
        type: ["string", "null"],
        description: "Linux distribution name when running in a VM, else null.",
      },
      bootMode: {
        type: "string",
        enum: ["auto", "9p", "ext2", "disabled", "native"],
        description: "Configured WebVM boot mode.",
      },
      engine: {
        type: ["string", "null"],
        description: "Configured WebVM engine when applicable, else null.",
      },
      ready: {
        type: "boolean",
        description: "Whether the execution environment is currently ready.",
      },
      booting: {
        type: "boolean",
        description: "Whether the WebVM is currently booting.",
      },
      bootAttempted: {
        type: "boolean",
        description: "Whether a WebVM boot has been attempted this session.",
      },
      busy: {
        type: "boolean",
        description:
          "Whether the WebVM is currently busy running a command or attached to a terminal.",
      },
      workspacePath: {
        type: ["string", "null"],
        description:
          "Guest path where the OPFS workspace is synced (typically /home/user), or null in host-native headless mode.",
      },
      allowFullInternetAccess: {
        type: "boolean",
        description:
          "Whether Settings -> Networking -> Allow full internet access is enabled.",
      },
      netMode: {
        type: ["string", "null"],
        description: "Active or effective network mode.",
      },
      diskMode: {
        type: ["string", "null"],
        description: "Active or configured VM data disk persistence mode.",
      },
      x11: {
        type: "object",
        properties: {
          enabled: {
            type: "boolean",
            description: "Whether X11 GUI forwarding is enabled.",
          },
          transport: {
            type: ["string", "null"],
            description: "Configured X11 transport ('tcp' or 'unix'), or null.",
          },
          display: {
            type: ["string", "null"],
            description:
              "Guest DISPLAY value ('127.0.0.1:0' or ':0') when X11 is enabled, else null.",
          },
        },
        required: ["enabled", "transport", "display"],
      },
      sound: {
        type: "object",
        properties: {
          enabled: {
            type: "boolean",
            description: "Whether WebVM sound output is enabled.",
          },
          driver: {
            type: ["string", "null"],
            description:
              "Guest audio driver ('kwsnd' for Unkernel, 'sb16' for v86), or null.",
          },
          device: {
            type: ["string", "null"],
            description: "Guest ALSA/OSS device node summary, or null.",
          },
        },
        required: ["enabled", "driver", "device"],
      },
      error: {
        type: ["string", "null"],
        description: "Last VM boot or status error, if any.",
      },
    },
    required: [
      "runtime",
      "arch",
      "distro",
      "bootMode",
      "engine",
      "ready",
      "booting",
      "bootAttempted",
      "busy",
      "workspacePath",
      "allowFullInternetAccess",
      "netMode",
      "diskMode",
      "x11",
      "error",
    ],
  },
};

export const x11_list_windows: ToolDefinition = {
  name: "x11_list_windows",
  description:
    "List currently open X11 GUI windows rendered from Unkernel WebVM. " +
    "Returns each window's windowId, title, width, height, mode, and active flag. " +
    "Degrades gracefully to an empty list when WebVM/X11 is disabled or no windows are open.",
  input_schema: {
    type: "object",
    properties: {},
  },
  output_schema: {
    type: "object",
    properties: {
      windows: {
        type: "array",
        items: {
          type: "object",
          properties: {
            windowId: { type: "number" },
            title: { type: "string" },
            width: { type: "number" },
            height: { type: "number" },
            mode: { type: "string" },
            active: { type: "boolean" },
          },
          required: ["windowId", "title", "width", "height", "mode", "active"],
        },
      },
    },
    required: ["windows"],
  },
};

export const x11_screenshot: ToolDefinition = {
  name: "x11_screenshot",
  description:
    "Capture a screenshot of an open X11 GUI window from Unkernel WebVM. " +
    "Returns an image block for multimodal inspection and optionally saves the PNG/JPEG to an OPFS workspace path (save_path) for non-vision or file-based workflows.",
  input_schema: {
    type: "object",
    properties: {
      window_id: {
        type: "number",
        description:
          "Optional X11 window ID from x11_list_windows. Defaults to the active/topmost X11 window.",
      },
      save_path: {
        type: "string",
        description:
          "Optional relative OPFS workspace path (e.g. 'screenshots/xeyes.png') to save the captured image.",
      },
      format: {
        type: "string",
        enum: ["png", "jpeg"],
        description:
          "Image format ('png' by default; automatically falls back to 'jpeg' if PNG exceeds inline size limits).",
      },
      max_width: {
        type: "number",
        description:
          "Optional maximum width in pixels to downscale the captured image proportionally.",
      },
      max_height: {
        type: "number",
        description:
          "Optional maximum height in pixels to downscale the captured image proportionally.",
      },
    },
  },
};

export const x11_interact: ToolDefinition = {
  name: "x11_interact",
  description:
    "Send mouse or keyboard input to an open X11 GUI window using window-local coordinates (from x11_list_windows / x11_screenshot), or request closing the window.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "click",
          "double_click",
          "move",
          "scroll",
          "type_text",
          "key_combo",
          "close",
        ],
        description: "The X11 interaction to perform.",
      },
      window_id: {
        type: "number",
        description:
          "Optional target X11 window ID from x11_list_windows. Defaults to the active/topmost window.",
      },
      x: {
        type: "number",
        description:
          "Window-local X coordinate in pixels (required for click, double_click, move, scroll).",
      },
      y: {
        type: "number",
        description:
          "Window-local Y coordinate in pixels (required for click, double_click, move, scroll).",
      },
      button: {
        type: "string",
        enum: ["left", "middle", "right"],
        description: "Mouse button for click or double_click (default: left).",
      },
      delta_y: {
        type: "number",
        description:
          "Scroll delta in pixels (negative scrolls up, positive scrolls down; required for scroll).",
      },
      text: {
        type: "string",
        description:
          "Text string to type (required for type_text; max 2000 chars).",
      },
      keys: {
        type: "string",
        description:
          "Key or modifier combo such as 'Return', 'Escape', 'Ctrl+c', 'Alt+F4' (required for key_combo).",
      },
    },
    required: ["action"],
  },
  output_schema: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
      windowId: { type: "number" },
      title: { type: "string" },
      action: { type: "string" },
      detail: { type: "string" },
    },
    required: ["ok", "windowId", "title", "action", "detail"],
  },
};

export const x11_wait_for_window: ToolDefinition = {
  name: "x11_wait_for_window",
  description:
    "Wait for an X11 GUI window to map (optionally filtering by title_contains or window_id) instead of polling with sleep.",
  input_schema: {
    type: "object",
    properties: {
      title_contains: {
        type: "string",
        description:
          "Optional case-insensitive substring to match against the X11 window title.",
      },
      window_id: {
        type: "number",
        description: "Optional specific X11 window ID to wait for.",
      },
      timeout_ms: {
        type: "number",
        description:
          "Maximum time to wait in milliseconds (clamped between 100 and 30000; default 5000).",
      },
    },
  },
  output_schema: {
    type: "object",
    properties: {
      matched: { type: "boolean" },
      window: {
        type: ["object", "null"],
        properties: {
          windowId: { type: "number" },
          title: { type: "string" },
          width: { type: "number" },
          height: { type: "number" },
          mode: { type: "string" },
          active: { type: "boolean" },
        },
        required: ["windowId", "title", "width", "height", "mode", "active"],
      },
      windows: {
        type: "array",
        items: {
          type: "object",
          properties: {
            windowId: { type: "number" },
            title: { type: "string" },
            width: { type: "number" },
            height: { type: "number" },
            mode: { type: "string" },
            active: { type: "boolean" },
          },
          required: ["windowId", "title", "width", "height", "mode", "active"],
        },
      },
    },
    required: ["matched", "window", "windows"],
  },
};

export const terminal_read: ToolDefinition = {
  name: "terminal_read",
  description:
    "Read recent output from the active interactive WebVM terminal PTY session (useful for TUI apps like vim, htop, or interactive REPLs). " +
    "Returns active status and buffered lines without mutating state.",
  input_schema: {
    type: "object",
    properties: {
      lines: {
        type: "number",
        description:
          "Maximum number of trailing lines to return (clamped 1..500; default 100).",
      },
      strip_ansi: {
        type: "boolean",
        description:
          "Whether to strip ANSI escape sequences from the output (default true).",
      },
    },
  },
  output_schema: {
    type: "object",
    properties: {
      active: { type: "boolean" },
      output: { type: "string" },
      lines: { type: "number" },
      totalLines: { type: "number" },
      truncated: { type: "boolean" },
    },
    required: ["active", "output", "lines", "totalLines", "truncated"],
  },
};

export const terminal_send: ToolDefinition = {
  name: "terminal_send",
  description:
    "Send raw text and/or named control/navigation keys (e.g. 'enter', 'esc', 'tab', 'ctrl+c', 'up') to the active interactive WebVM terminal PTY session, then read back recent output.",
  input_schema: {
    type: "object",
    properties: {
      data: {
        type: "string",
        description:
          "Optional raw text to write to the terminal PTY (max 4096 chars).",
      },
      keys: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional sequence of named keys to append after data (e.g. ['ctrl+c', 'enter', 'up']).",
      },
      press_enter: {
        type: "boolean",
        description:
          "Append carriage return ('\\r') after data and before keys (default false).",
      },
      wait_ms: {
        type: "number",
        description:
          "Milliseconds to wait after sending before reading terminal output (clamped 0..5000; default 150).",
      },
      lines: {
        type: "number",
        description:
          "Maximum trailing lines to include in the returned output snapshot (clamped 1..500; default 100).",
      },
      strip_ansi: {
        type: "boolean",
        description:
          "Whether to strip ANSI escape sequences in the returned snapshot (default true).",
      },
    },
  },
  output_schema: {
    type: "object",
    properties: {
      sent: { type: "boolean" },
      bytesSent: { type: "number" },
      active: { type: "boolean" },
      output: { type: "string" },
    },
    required: ["sent", "bytesSent", "active", "output"],
  },
};

export const vm_preview_port: ToolDefinition = {
  name: "vm_preview_port",
  description:
    "Fetch an HTTP resource from a loopback server (127.0.0.1:<port>) running inside WebVM, save it to the OPFS workspace, and optionally open it in ShadowClaw's viewer.",
  input_schema: {
    type: "object",
    properties: {
      port: {
        type: "number",
        description: "TCP port on guest 127.0.0.1 (1..65535).",
      },
      path: {
        type: "string",
        description: "HTTP request path starting with '/' (default '/').",
      },
      method: {
        type: "string",
        enum: ["GET", "HEAD"],
        description: "HTTP method (default 'GET').",
      },
      save_path: {
        type: "string",
        description:
          "Optional workspace path to save the response body (default '.previews/port-<port>.<ext>').",
      },
      open_in_viewer: {
        type: "boolean",
        description:
          "Open the saved preview file in ShadowClaw's file viewer (default true).",
      },
      timeout: {
        type: "number",
        description: "Request timeout in seconds (clamped 1..30; default 10).",
      },
    },
    required: ["port"],
  },
  output_schema: {
    type: "object",
    properties: {
      port: { type: "number" },
      path: { type: "string" },
      status: { type: ["number", "null"] },
      contentType: { type: ["string", "null"] },
      bytes: { type: "number" },
      savedPath: { type: ["string", "null"] },
      openedInViewer: { type: "boolean" },
      textPreview: { type: ["string", "null"] },
    },
    required: [
      "port",
      "path",
      "status",
      "contentType",
      "bytes",
      "savedPath",
      "openedInViewer",
      "textPreview",
    ],
  },
};

export const vm_list_apps: ToolDefinition = {
  name: "vm_list_apps",
  description:
    "List graphical/desktop applications installed in the WebVM, discovered from freedesktop `.desktop` files " +
    "(NoDisplay/Hidden/OnlyShowIn filtered, site allowList applied). Use the returned `id` with vm_launch_app.",
  input_schema: { type: "object", properties: {} },
  output_schema: {
    type: "object",
    properties: {
      apps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            comment: { type: "string" },
            icon: { type: "string" },
            terminal: { type: "boolean" },
            categories: { type: "array", items: { type: "string" } },
            path: { type: "string" },
            exec: { type: "string" },
          },
          required: ["id", "name", "terminal"],
        },
      },
      count: { type: "number" },
    },
    required: ["apps", "count"],
  },
};

export const vm_launch_app: ToolDefinition = {
  name: "vm_launch_app",
  description:
    "Launch a desktop application in the WebVM by its `.desktop` id (from vm_list_apps). GUI apps start detached and " +
    "appear as X11 windows (use x11_wait_for_window / x11_screenshot next); apps with Terminal=true are sent to the " +
    "interactive terminal. If the app exits within ~1.5s the result includes its exit code and stderr.",
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: 'The `.desktop` id, for example "freecell.desktop".',
      },
    },
    required: ["id"],
  },
  output_schema: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
      id: { type: "string" },
      name: { type: "string" },
      mode: { type: "string", enum: ["gui", "terminal"] },
      command: { type: "string" },
      exited: { type: "boolean" },
      exitCode: { type: "number" },
      stderr: { type: "string" },
      terminalSent: { type: "boolean" },
      error: { type: "string" },
    },
    required: ["ok", "id"],
  },
};
