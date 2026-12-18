/**
 * Headless mode flag.
 *
 * Set to `true` when the agent is running in the headless CLI participant
 * mode (i.e. `npx shadow-claw agent`). Browser-only tools check this flag
 * and return a clear error rather than silently failing.
 */

let _headless = false;

export type HeadlessA2UISink = (payload: {
  groupId: string;
  messages: unknown[];
}) => void | Promise<void>;

let _headlessA2UISink: HeadlessA2UISink | null = null;

/**
 * A2UI tools that become safe to run in headless mode once an external
 * renderer sink (TTY, HTTP Control Plane, WebRTC, or A2A) is attached.
 */
export const A2UI_TOOLS: ReadonlySet<string> = new Set([
  "render_component",
  "list_components",
  "call_renderer_function",
]);

/**
 * Tools that require an interactive browser environment (DOM, canvas, Web Components,
 * PeerJS rooms, Web Share, Web Push notifications, or subagents).
 * In headless mode, these tools are never presented to the LLM or executed.
 */
export const BROWSER_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "ask_user",
  "attach_file_to_chat",
  "call_renderer_function",
  "clear_chat",
  "create_room",
  "invite_to_room",
  "leave_room",
  "list_components",
  "list_room_members",
  "open_file",
  "render_component",
  "send_file",
  "send_notification",
  "show_toast",
  "spawn_subagent",
  "terminal_read",
  "terminal_send",
  "vm_launch_app",
  "vm_list_apps",
  "vm_preview_port",
  "x11_interact",
  "x11_list_windows",
  "x11_screenshot",
  "x11_wait_for_window",
]);

/**
 * Returns true if the tool can be safely presented and executed in headless CLI mode.
 */
export function isToolHeadlessSafe(toolName: string): boolean {
  if (_headlessA2UISink !== null && A2UI_TOOLS.has(toolName)) {
    return true;
  }
  return !BROWSER_ONLY_TOOLS.has(toolName);
}

/**
 * Filters a list of tool definitions or schemas to retain only headless-safe tools.
 */
export function filterHeadlessTools<T extends { name: string }>(
  tools: T[],
): T[] {
  return tools.filter((t) => isToolHeadlessSafe(t.name));
}

/**
 * Register or clear an A2UI renderer sink for headless CLI execution.
 */
export function setHeadlessA2UISink(sink: HeadlessA2UISink | null): void {
  _headlessA2UISink = sink;
}

/**
 * Return the active headless A2UI sink, if any.
 */
export function getHeadlessA2UISink(): HeadlessA2UISink | null {
  return _headlessA2UISink;
}

/**
 * Return true if an A2UI renderer sink is attached for headless execution.
 */
export function hasHeadlessA2UISink(): boolean {
  return _headlessA2UISink !== null;
}

/**
 * Returns true when the process is running as a headless CLI agent,
 * not in a browser Web Worker.
 */
export function isHeadlessMode(): boolean {
  return _headless;
}

/**
 * Enable or disable headless mode. Call `setHeadlessMode(true)` early in
 * the CLI agent bootstrap, before any tool execution.
 */
export function setHeadlessMode(value: boolean): void {
  _headless = value;
}
