import {
  describe,
  expect,
  it,
  jest,
  beforeEach,
  afterEach,
} from "@jest/globals";
import http from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  parseA2UIInput,
  runA2UIValidate,
  runA2UISend,
  runA2UIRender,
} from "./a2ui.js";
import { CliControlClient } from "../utils/control-client.js";

describe("shadow-claw a2ui CLI commands", () => {
  let logSpy: any;
  let errorSpy: any;
  let tmpDir: string;

  beforeEach(async () => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = 0;
    tmpDir = await mkdtemp(path.join(tmpdir(), "shadowclaw-a2ui-cli-"));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process.exitCode = 0;
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("parses JSONL, single JSON object, or JSON array inputs", () => {
    expect(
      parseA2UIInput(
        '{"version":"1.0","createSurface":{"surfaceId":"a"}}\n\n{"version":"1.0","deleteSurface":{"surfaceId":"a"}}',
      ),
    ).toHaveLength(2);
    expect(
      parseA2UIInput('[{"version":"1.0","deleteSurface":{"surfaceId":"a"}}]'),
    ).toHaveLength(1);
    expect(
      parseA2UIInput('{"version":"1.0","deleteSurface":{"surfaceId":"a"}}'),
    ).toHaveLength(1);
  });

  it("validates valid JSONL files and fails with structured errors on invalid messages", async () => {
    const validPath = path.join(tmpDir, "valid.jsonl");
    await writeFile(
      validPath,
      JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "cli_s1",
          components: [{ id: "root", component: "Text", text: "Valid" }],
        },
      }) + "\n",
      "utf8",
    );

    const okRes = await runA2UIValidate(validPath, {});
    expect(okRes.valid).toBe(true);
    expect(logSpy).toHaveBeenCalled();
    expect(process.exitCode).toBe(0);

    const invalidPath = path.join(tmpDir, "invalid.jsonl");
    await writeFile(
      invalidPath,
      JSON.stringify({ version: "1.0", createSurface: {} }) + "\n",
      "utf8",
    );

    const badRes = await runA2UIValidate(invalidPath, { strict: true });
    expect(badRes.valid).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("sends A2UI JSONL over control plane HTTP/WebRTC and streams inbound events with --wait", async () => {
    const msgFile = path.join(tmpDir, "surface.jsonl");
    await writeFile(
      msgFile,
      JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "remote_1",
          components: [{ id: "root", component: "Text", text: "Hi Browser" }],
        },
      }) + "\n",
      "utf8",
    );

    // Start a tiny mock SSE server for /api/control/a2ui/events
    let sseResRef: any = null;
    let resolveSseReady!: () => void;
    const sseReadyPromise = new Promise<void>((resolve) => {
      resolveSseReady = resolve;
    });

    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/api/control/a2ui/events")) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(`event: ready\ndata: {"status":"ok"}\n\n`);
        sseResRef = res;
        resolveSseReady();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address() as any;

    const sendSpy = jest
      .spyOn(CliControlClient.prototype, "sendCommand")
      .mockResolvedValueOnce({ success: true, data: { rendered: 1 } });

    const stdout = new PassThrough();
    let out = "";
    let resolveOut!: () => void;
    const outReceivedPromise = new Promise<void>((resolve) => {
      resolveOut = resolve;
    });
    stdout.on("data", (c) => {
      out += c.toString();
      if (out.includes('"name":"clicked"')) {
        resolveOut();
      }
    });

    const abort = new AbortController();
    const sendPromise = runA2UISend(msgFile, {
      client: "browser-1",
      group: "br:main",
      host: "127.0.0.1",
      port: addr.port,
      token: "tok",
      wait: true,
      signal: abort.signal,
      stdout,
    });

    // Wait deterministically for SSE connection before emitting event
    await sseReadyPromise;
    expect(sendSpy).toHaveBeenCalledWith(
      "browser-1",
      "render-a2ui",
      expect.objectContaining({
        groupId: "br:main",
        messages: [
          expect.objectContaining({
            version: "1.0",
            createSurface: expect.objectContaining({ surfaceId: "remote_1" }),
          }),
        ],
      }),
      30000,
    );

    sseResRef?.write(
      `event: a2ui:event\ndata: ${JSON.stringify({
        clientId: "browser-1",
        messages: [
          {
            version: "1.0",
            action: {
              name: "clicked",
              surfaceId: "remote_1",
              sourceComponentId: "root",
              timestamp: "2026-01-01T00:00:00Z",
              context: {},
            },
          },
        ],
      })}\n\n`,
    );

    await outReceivedPromise;
    abort.abort();
    await sendPromise;
    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(out).toContain('"name":"clicked"');
  });

  it("renders JSONL surfaces to stdout in non-interactive mode", async () => {
    const stdout = new PassThrough();
    let rendered = "";
    stdout.on("data", (c) => {
      rendered += c.toString();
    });

    await runA2UIRender(undefined, {
      color: false,
      nonInteractive: true,
      stdout,
      _stdinData: JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "tty_1",
          components: [{ id: "root", component: "Text", text: "Hello TTY" }],
        },
      }),
    });

    expect(rendered).toContain("Hello TTY");
    expect(rendered).not.toMatch(/\x1b\[/);
  });
});
