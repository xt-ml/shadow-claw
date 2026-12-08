/**
 * ShadowClaw CLI — `a2ui` command group
 *
 * Subcommands:
 *   shadow-claw a2ui validate [file|-] [--strict]
 *   shadow-claw a2ui send [file|-] [--client <id>] [--group <id>] [--transport http|webrtc] [--wait]
 *   shadow-claw a2ui render [file|-] [--no-color] [--non-interactive]
 */

import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import process from "node:process";
import { CliControlClient } from "../utils/control-client.js";
import { readStdin } from "../utils/stdin.js";
import { decodeAgentToRendererMessage } from "../../ui/a2ui/protocol/codec.js";
import { validateAgentToRendererMessage } from "../../ui/a2ui/utils/validate-a2ui-message.js";
import { A2UITtyRenderer } from "./a2ui-tty-renderer.js";

export interface A2UICommandOptions {
  client?: string;
  group?: string;
  transport?: string;
  host?: string;
  port?: number | string;
  token?: string;
  https?: boolean;
  insecure?: boolean;
  cacheDir?: string;
  peerId?: string;
  renewPeerId?: boolean;
  timeout?: string | number;
  wait?: boolean;
  strict?: boolean;
  color?: boolean;
  columns?: number;
  nonInteractive?: boolean;
  interactive?: boolean;
  quiet?: boolean;
  signal?: AbortSignal;
  _stdinData?: string | null;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
}

export function parseA2UIInput(rawText: string): unknown[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  // Try single JSON object first (supports multi-line pretty-printed JSON)
  if (trimmed.startsWith("{")) {
    try {
      const single = JSON.parse(trimmed);
      return [single];
    } catch {
      // Fall through to JSONL line-by-line parsing
    }
  }

  const messages: unknown[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    messages.push(JSON.parse(t));
  }
  return messages;
}

async function loadInputMessages(
  fileArg: string | undefined,
  options: A2UICommandOptions,
): Promise<unknown[]> {
  let rawText: string;
  if (fileArg && fileArg !== "-") {
    rawText = await readFile(fileArg, "utf8");
  } else if (options._stdinData !== undefined && options._stdinData !== null) {
    rawText = options._stdinData;
  } else {
    rawText = (await readStdin({ timeoutMs: 2000 })) || "";
  }
  return parseA2UIInput(rawText);
}

export async function runA2UIValidate(
  fileArg: string | undefined,
  options: A2UICommandOptions = {},
): Promise<{ valid: boolean; count: number; errors: string[] }> {
  const messages = await loadInputMessages(fileArg, options);
  const errors: string[] = [];

  if (messages.length === 0) {
    const msg = "Error: No A2UI messages found in input.";
    if (!options.quiet) console.error(msg);
    process.exitCode = 1;
    return { valid: false, count: 0, errors: [msg] };
  }

  messages.forEach((raw, idx) => {
    const candidate = options.strict
      ? raw
      : (decodeAgentToRendererMessage(raw)?.message ?? raw);
    const res = validateAgentToRendererMessage(candidate);
    if (!res.valid) {
      for (const err of res.errors) {
        errors.push(`Message ${idx + 1} (${err.path}): ${err.message}`);
      }
    }
  });

  if (errors.length > 0) {
    if (!options.quiet) {
      for (const e of errors) console.error(e);
    }
    process.exitCode = 1;
    return { valid: false, count: messages.length, errors };
  }

  if (!options.quiet) {
    console.log(`Valid A2UI v1.0 stream (${messages.length} message(s)).`);
  }
  return { valid: true, count: messages.length, errors: [] };
}

function subscribeA2UISSEEvents(
  client: CliControlClient,
  targetClientId: string,
  stdout: NodeJS.WritableStream,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const mod = client.protocol === "https" ? https : http;
    const headers: Record<string, string> = {};
    if (client.token) {
      headers["x-control-token"] = client.token;
    }

    const req = mod.request(
      {
        hostname: client.host,
        port: client.port,
        path: `/api/control/a2ui/events?clientId=${encodeURIComponent(targetClientId)}`,
        method: "GET",
        headers,
        ...(client.protocol === "https"
          ? { rejectUnauthorized: client.rejectUnauthorized }
          : {}),
      },
      (res) => {
        let buffer = "";
        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.includes("event: a2ui:event")) continue;
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data:")) continue;
              const jsonText = line.slice(5).trim();
              if (!jsonText) continue;
              try {
                const payload = JSON.parse(jsonText);
                const msgs = Array.isArray(payload?.messages)
                  ? payload.messages
                  : [payload];
                for (const m of msgs) {
                  stdout.write(`${JSON.stringify(m)}\n`);
                }
              } catch {
                // ignore malformed SSE JSON frame
              }
            }
          }
        });
        res.on("end", () => resolve());
        res.on("close", () => resolve());
      },
    );

    req.on("error", () => resolve());
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          req.destroy();
          resolve();
        },
        { once: true },
      );
    }
    req.end();
  });
}

export async function runA2UISend(
  fileArg: string | undefined,
  options: A2UICommandOptions = {},
): Promise<{ success: boolean; clientId?: string; count: number }> {
  const rawMessages = await loadInputMessages(fileArg, options);
  if (rawMessages.length === 0) {
    const err = "Error: No A2UI messages found to send.";
    if (!options.quiet) console.error(err);
    process.exitCode = 1;
    return { success: false, count: 0 };
  }

  const decodedMessages = rawMessages.map(
    (m) => decodeAgentToRendererMessage(m)?.message ?? m,
  );

  const client = new CliControlClient({
    host: options.host,
    port: options.port !== undefined ? Number(options.port) : undefined,
    token: options.token,
    https: options.https,
    insecure: options.insecure,
    transport: options.transport === "webrtc" ? "webrtc" : "http",
    cacheDir: options.cacheDir,
    peerId: options.peerId,
    renewPeerId: options.renewPeerId,
  });

  let targetClientId = options.client;
  if (!targetClientId) {
    const clients = await client.listClients();
    if (!clients || clients.length === 0) {
      const msg = "Error: No connected browser clients found.";
      if (!options.quiet) console.error(msg);
      process.exitCode = 1;
      return { success: false, count: 0 };
    }
    targetClientId = clients[0].clientId;
  }

  const timeoutMs =
    options.timeout !== undefined ? Number(options.timeout) * 1000 : 30_000;
  const result = await client.sendCommand(
    targetClientId!,
    "render-a2ui",
    {
      messages: decodedMessages,
      ...(options.group ? { groupId: options.group } : {}),
    },
    timeoutMs,
  );

  if (!result?.success) {
    if (!options.quiet) {
      console.error(
        `Error sending A2UI to "${targetClientId}": ${result?.error || "Unknown error"}`,
      );
    }
    process.exitCode = 1;
    return {
      success: false,
      clientId: targetClientId,
      count: decodedMessages.length,
    };
  }

  if (options.wait) {
    await subscribeA2UISSEEvents(
      client,
      targetClientId!,
      options.stdout ?? process.stdout,
      options.signal,
    );
  } else if (!options.quiet) {
    console.log(
      `Dispatched ${decodedMessages.length} A2UI message(s) to ${targetClientId}.`,
    );
  }

  return {
    success: true,
    clientId: targetClientId,
    count: decodedMessages.length,
  };
}

export async function runA2UIRender(
  fileArg: string | undefined,
  options: A2UICommandOptions = {},
): Promise<void> {
  const messages = await loadInputMessages(fileArg, options);
  const stdout = options.stdout ?? process.stdout;
  const renderer = new A2UITtyRenderer({
    color: options.color,
    columns: options.columns,
  });

  renderer.processMessages(messages);

  const interactive =
    options.interactive !== undefined
      ? options.interactive
      : !options.nonInteractive && Boolean(process.stdin.isTTY);

  if (!interactive) {
    const rendered = renderer.renderToString();
    if (rendered) {
      stdout.write(`${rendered}\n`);
    }
    return;
  }

  await renderer.runInteractiveLoop({
    input: options.stdin ?? process.stdin,
    output: stdout,
    onAction: (actionMessage) => {
      stdout.write(`${JSON.stringify(actionMessage)}\n`);
    },
  });
}

export async function runA2UICommand(
  subcommand: string,
  fileArg?: string,
  options: A2UICommandOptions = {},
): Promise<unknown> {
  switch (subcommand) {
    case "validate":
      return await runA2UIValidate(fileArg, options);
    case "send":
      return await runA2UISend(fileArg, options);
    case "render":
      return await runA2UIRender(fileArg, options);
    default:
      console.error(
        `Unknown a2ui subcommand "${subcommand}". Use: validate | send | render`,
      );
      process.exitCode = 1;
      return { success: false };
  }
}
