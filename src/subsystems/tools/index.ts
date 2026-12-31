/**
 * ShadowClaw — Tool definitions
 *
 * Each tool is defined in its own module and assembled here.
 */

import type { ToolDefinition } from "./types.js";

import { bash } from "./bash.js";
import {
  bluesky_create_post,
  bluesky_get_thread,
  manage_bluesky,
} from "./bluesky.js";
import { clear_chat, ask_user } from "./chat.js";
import {
  manage_email,
  email_read_messages,
  email_send_message,
} from "./email.js";
import { fetch_file, fetch_url, web_search } from "./fetch.js";
import { javascript } from "./javascript.js";
import { remote_mcp_call_tool, remote_mcp_list_tools } from "./mcp.js";
import { list_tool_profiles, manage_tools } from "./manage-tools.js";
import { update_memory } from "./memory.js";
import { send_notification, show_toast } from "./notifications.js";
import {
  call_renderer_function,
  list_components,
  render_component,
} from "./a2ui.js";
import { spawn_subagent } from "./subagent.js";
import { get_current_time } from "./time.js";
import {
  terminal_read,
  terminal_send,
  vm_launch_app,
  vm_list_apps,
  vm_preview_port,
  vm_status,
  x11_interact,
  x11_list_windows,
  x11_screenshot,
  x11_wait_for_window,
} from "./vm.js";

import {
  attach_file_to_chat,
  copy_file,
  create_directory,
  delete_file,
  diff_files,
  list_files,
  move_file,
  open_file,
  patch_file,
  read_file,
  search_files,
  send_file,
  write_file,
} from "./files.js";

import {
  git_add,
  git_branch,
  git_branches,
  git_checkout,
  git_clone,
  git_commit,
  git_config,
  git_delete_branch,
  git_delete_repo,
  git_diff,
  git_fetch,
  git_init,
  git_list_repos,
  git_log,
  git_merge,
  git_pull,
  git_push,
  git_read_file_at_ref,
  git_remote,
  git_reset,
  git_show,
  git_status,
  git_tag,
  git_unstage,
} from "./git.js";

import {
  create_task,
  delete_task,
  disable_task,
  enable_task,
  list_tasks,
  run_task,
  update_task,
} from "./tasks.js";

import {
  create_room,
  invite_to_room,
  leave_room,
  list_room_members,
} from "./rooms.js";

import {
  end_call,
  get_call_status,
  propose_call,
  share_call_invite,
} from "./call.js";
import {
  connect_shared_folder,
  create_shared_folder,
  disconnect_shared_folder,
  list_shared_folders,
  resolve_shared_folder_conflict,
  share_folder_link,
  sync_shared_folder,
  unshare_shared_folder,
} from "./shared-folders.js";

import {
  summarize_text,
  write_text,
  rewrite_text,
  proofread_text,
  detect_language,
  translate_text,
} from "./builtin-ai.js";

import { list_peers, prompt_peer } from "./peer.js";

export { list_peers, prompt_peer };
export { activate_skill } from "../skills/tool.js";
export {
  okf,
  okf_add,
  okf_index,
  okf_init,
  okf_list,
  okf_read,
  okf_validate,
} from "../okf/tools.js";

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  ask_user,
  attach_file_to_chat,
  bash,
  bluesky_create_post,
  bluesky_get_thread,
  clear_chat,
  connect_shared_folder,
  copy_file,
  create_directory,
  create_room,
  create_shared_folder,
  create_task,
  delete_file,
  delete_task,
  detect_language,
  diff_files,
  disable_task,
  disconnect_shared_folder,
  email_read_messages,
  email_send_message,
  enable_task,
  fetch_file,
  fetch_url,
  get_current_time,
  git_add,
  git_branch,
  git_branches,
  git_checkout,
  git_clone,
  git_commit,
  git_config,
  git_delete_branch,
  git_delete_repo,
  git_diff,
  git_fetch,
  git_init,
  git_list_repos,
  git_log,
  git_merge,
  git_pull,
  git_push,
  git_read_file_at_ref,
  git_remote,
  git_reset,
  git_show,
  git_status,
  git_tag,
  git_unstage,
  invite_to_room,
  javascript,
  leave_room,
  call_renderer_function,
  list_components,
  list_files,
  list_peers,
  list_room_members,
  list_shared_folders,
  list_tasks,
  list_tool_profiles,
  manage_bluesky,
  end_call,
  get_call_status,
  propose_call,
  share_call_invite,
  manage_email,
  manage_tools,
  move_file,
  open_file,
  patch_file,
  prompt_peer,
  proofread_text,
  read_file,
  remote_mcp_call_tool,
  remote_mcp_list_tools,
  render_component,
  resolve_shared_folder_conflict,
  rewrite_text,
  run_task,
  search_files,
  send_file,
  send_notification,
  share_folder_link,
  show_toast,
  spawn_subagent,
  summarize_text,
  sync_shared_folder,
  terminal_read,
  terminal_send,
  translate_text,
  unshare_shared_folder,
  update_memory,
  update_task,
  vm_launch_app,
  vm_list_apps,
  vm_preview_port,
  vm_status,
  web_search,
  write_file,
  write_text,
  x11_interact,
  x11_list_windows,
  x11_screenshot,
  x11_wait_for_window,
];
