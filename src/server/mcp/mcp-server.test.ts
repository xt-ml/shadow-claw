import { describe, it, expect, jest } from "@jest/globals";
import { McpServer } from "./mcp-server.js";
import {
  MCP_ERROR_CODES,
  MCP_PROTOCOL_VERSION_2026_07_28,
  type McpTool,
} from "./types.js";
import { getPackageVersion } from "../utils/package-version.js";

describe("McpServer", () => {
  function createServer(tools: McpTool[] = []) {
    const server = new McpServer({
      name: "shadow-claw-test",
      version: "1.25.0",
      tools,
    });
    return server;
  }

  describe("server/discover", () => {
    it("defaults version to package.json version when no version is provided", () => {
      const server = new McpServer();
      expect(server.serverInfo.version).toBe(getPackageVersion());
    });

    it("returns discovery response with 2026-07-28 and capabilities", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
      });

      expect(res).not.toBeNull();
      if (res && "result" in res) {
        expect(res.jsonrpc).toBe("2.0");
        expect(res.id).toBe(1);
        expect(res.result.protocolVersion).toBe(
          MCP_PROTOCOL_VERSION_2026_07_28,
        );
        expect(res.result.supportedProtocolVersions).toContain("2026-07-28");
        expect(res.result.serverInfo.name).toBe("shadow-claw-test");
        expect(res.result.capabilities.tools).toBeDefined();
      }
    });
  });

  describe("tools/list", () => {
    it("returns tools in deterministic alphabetical order with cache hints and resultType: complete", async () => {
      const testTools: McpTool[] = [
        {
          name: "zebra_tool",
          description: "Zebra description",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "alpha_tool",
          description: "Alpha description",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "beta_tool",
          description: "Beta description",
          inputSchema: { type: "object", properties: {} },
        },
      ];

      const server = createServer(testTools);
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });

      expect(res).not.toBeNull();
      if (res && "result" in res) {
        expect(res.result.resultType).toBe("complete");
        expect(res.result.ttlMs).toBe(5000);
        expect(res.result.cacheScope).toBe("private");
        const names = res.result.tools.map((t: any) => t.name);
        expect(names).toEqual(["alpha_tool", "beta_tool", "zebra_tool"]);
      }
    });
  });

  describe("tools/call", () => {
    it("executes registered tool handler and returns content items", async () => {
      const server = createServer([
        {
          name: "greet",
          description: "Greet user",
          inputSchema: {
            type: "object",
            properties: { name: { type: "string" } },
          },
        },
      ]);

      server.registerToolHandler("greet", async (args) => {
        return {
          content: [{ type: "text", text: `Hello, ${args.name || "friend"}!` }],
        };
      });

      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "greet",
          arguments: { name: "Agent" },
        },
      });

      expect(res).not.toBeNull();
      if (res && "result" in res) {
        expect(res.result.resultType).toBe("complete");
        expect(res.result.content[0].text).toBe("Hello, Agent!");
      }
    });

    it("returns error response if tool is unknown", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "nonexistent",
        },
      });

      expect(res).not.toBeNull();
      if (res && "error" in res) {
        expect(res.error.code).toBe(MCP_ERROR_CODES.InvalidParams);
        expect(res.error.message).toContain("nonexistent");
      }
    });

    it("supports MRTR pattern with input_required result", async () => {
      const server = createServer([
        {
          name: "ask_user",
          description: "Ask user for input",
          inputSchema: { type: "object", properties: {} },
        },
      ]);

      server.registerToolHandler(
        "ask_user",
        async (_args, _meta, inputResponses) => {
          if (!inputResponses || !inputResponses["confirm"]) {
            return {
              resultType: "input_required",
              inputRequests: [
                {
                  id: "confirm",
                  type: "prompt",
                  message: "Do you want to proceed? (yes/no)",
                },
              ],
            };
          }
          return {
            resultType: "complete",
            content: [
              { type: "text", text: `Confirmed: ${inputResponses["confirm"]}` },
            ],
          };
        },
      );

      // First round-trip: asks for input
      const res1 = await server.handleRequest({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "ask_user",
        },
      });

      expect(res1).not.toBeNull();
      if (res1 && "result" in res1) {
        expect(res1.result.resultType).toBe("input_required");
        expect(res1.result.inputRequests[0].id).toBe("confirm");
      }

      // Second round-trip: client retries with inputResponses
      const res2 = await server.handleRequest({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "ask_user",
          inputResponses: { confirm: "yes" },
        },
      });

      expect(res2).not.toBeNull();
      if (res2 && "result" in res2) {
        expect(res2.result.resultType).toBe("complete");
        expect(res2.result.content[0].text).toBe("Confirmed: yes");
      }
    });
  });

  describe("header validation & error handling", () => {
    it("returns HeaderMismatch (-32020) if Mcp-Method header does not match body", async () => {
      const server = createServer();
      const res = await server.handleRequest(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/list",
        },
        {
          "mcp-method": "tools/call",
        },
      );

      expect(res).not.toBeNull();
      if (res && "error" in res) {
        expect(res.error.code).toBe(MCP_ERROR_CODES.HeaderMismatch);
      }
    });

    it("returns HeaderMismatch (-32020) if Mcp-Name header does not match body", async () => {
      const server = createServer();
      const res = await server.handleRequest(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: "toolA" },
        },
        {
          "mcp-method": "tools/call",
          "mcp-name": "toolB",
        },
      );

      expect(res).not.toBeNull();
      if (res && "error" in res) {
        expect(res.error.code).toBe(MCP_ERROR_CODES.HeaderMismatch);
      }
    });

    it("returns UnsupportedProtocolVersion (-32022) on unsupported version header", async () => {
      const server = createServer();
      const res = await server.handleRequest(
        {
          jsonrpc: "2.0",
          id: 9,
          method: "server/discover",
        },
        {
          "mcp-protocol-version": "1999-01-01",
        },
      );

      expect(res).not.toBeNull();
      if (res && "error" in res) {
        expect(res.error.code).toBe(MCP_ERROR_CODES.UnsupportedProtocolVersion);
      }
    });
  });

  describe("legacy handshake compatibility", () => {
    it("gracefully answers legacy initialize request with server capabilities", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          clientInfo: { name: "Claude Desktop", version: "0.1.0" },
        },
      });

      expect(res).not.toBeNull();
      if (res && "result" in res) {
        expect(res.result.serverInfo.name).toBe("shadow-claw-test");
        expect(res.result.capabilities.tools).toBeDefined();
      }
    });

    it("accepts notifications/initialized notification", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });

      // Notification returns null or accepted
      expect(res).toBeNull();
    });
  });

  describe("error handling and task methods", () => {
    it("returns InvalidParams error when tool name parameter is missing", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {},
      });
      expect(res).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({
            code: MCP_ERROR_CODES.InvalidParams,
            message: "Missing required parameter 'name'",
          }),
        }),
      );
    });

    it("returns complete result with isError: true when tool handler throws an exception", async () => {
      const server = createServer([
        {
          name: "failing_tool",
          description: "Fails always",
          inputSchema: { type: "object", properties: {} },
        },
      ]);
      server.registerToolHandler("failing_tool", async () => {
        throw new Error("Something broke inside handler");
      });
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "failing_tool" },
      });
      expect(res).toEqual(
        expect.objectContaining({
          result: expect.objectContaining({
            isError: true,
            content: [
              {
                type: "text",
                text: "Error executing tool 'failing_tool': Something broke inside handler",
              },
            ],
          }),
        }),
      );
    });

    it("handles tasks/get and tasks/update methods", async () => {
      const server = createServer();

      // tasks/get missing taskId
      const errRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: 13,
        method: "tasks/get",
        params: {},
      });
      expect(errRes).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({
            code: MCP_ERROR_CODES.InvalidParams,
            message: "Missing taskId parameter",
          }),
        }),
      );

      // tasks/get valid taskId
      const getRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: 14,
        method: "tasks/get",
        params: { taskId: "task-123" },
      });
      expect(getRes).toEqual(
        expect.objectContaining({
          result: expect.objectContaining({
            task: { taskId: "task-123", status: "completed" },
          }),
        }),
      );

      // tasks/update with taskId
      const updateRes1 = await server.handleRequest({
        jsonrpc: "2.0",
        id: 15,
        method: "tasks/update",
        params: { taskId: "task-456" },
      });
      expect(updateRes1).toEqual(
        expect.objectContaining({
          result: expect.objectContaining({
            task: { taskId: "task-456", status: "running" },
          }),
        }),
      );

      // tasks/update without taskId defaults to 'unknown'
      const updateRes2 = await server.handleRequest({
        jsonrpc: "2.0",
        id: 16,
        method: "tasks/update",
        params: {},
      });
      expect(updateRes2).toEqual(
        expect.objectContaining({
          result: expect.objectContaining({
            task: { taskId: "unknown", status: "running" },
          }),
        }),
      );
    });

    it("returns null for unknown notifications without id", async () => {
      const server = createServer();
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        method: "custom/unknown_notification",
      });
      expect(res).toBeNull();
    });

    it("warns and continues when dynamic tool provider throws", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      const server = new McpServer({
        name: "dynamic-server",
        toolProvider: async () => {
          throw new Error("Failed to load dynamic tools");
        },
      });
      const tools = await server.getTools();
      expect(tools).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe("A2UI MCP extension (org.a2ui/ui)", () => {
    it("advertises org.a2ui/ui extension and resources capability, and serves a2ui:// resources", async () => {
      const { A2UI_MIME_TYPE, A2UI_PROTOCOL_VERSION } =
        await import("../../ui/a2ui/types.js");
      const server = createServer();
      expect(server.capabilities.extensions?.["org.a2ui/ui"]).toEqual({
        mimeType: A2UI_MIME_TYPE,
        version: A2UI_PROTOCOL_VERSION,
      });
      expect(server.capabilities.resources).toBeDefined();

      const a2uiMsgs = [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "mcp_surf_1",
            components: [{ id: "root", component: "Text", text: "From MCP" }],
          },
        },
      ];
      (server as any).registerA2UIResource("a2ui://dashboard", a2uiMsgs, {
        name: "Dashboard Layout",
      });

      const listRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "res-list",
        method: "resources/list",
      });
      expect((listRes as any).result.resources).toEqual([
        expect.objectContaining({
          uri: "a2ui://dashboard",
          mimeType: A2UI_MIME_TYPE,
          name: "Dashboard Layout",
        }),
      ]);

      const readRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "res-read",
        method: "resources/read",
        params: { uri: "a2ui://dashboard" },
      });
      expect((readRes as any).result.contents[0]).toEqual(
        expect.objectContaining({
          uri: "a2ui://dashboard",
          mimeType: A2UI_MIME_TYPE,
        }),
      );
      expect(JSON.parse((readRes as any).result.contents[0].text)).toEqual(
        a2uiMsgs,
      );
    });

    it("preserves _meta[org.a2ui/ui] and handles reserved a2ui_action / a2ui_error tools", async () => {
      const { A2UI_MIME_TYPE } = await import("../../ui/a2ui/types.js");
      const receivedEvents: any[] = [];
      const server = createServer([
        {
          name: "show_card",
          description: "Show card",
          inputSchema: { type: "object", properties: {} },
        },
      ]);
      server.registerToolHandler("show_card", async () => ({
        content: [
          {
            type: "resource",
            resource: {
              uri: "a2ui://card",
              mimeType: A2UI_MIME_TYPE,
              text: JSON.stringify([
                { version: "1.0", deleteSurface: { surfaceId: "s1" } },
              ]),
            },
          },
        ],
        _meta: {
          "org.a2ui/ui": { resourceUri: "a2ui://card" },
        },
      }));
      (server as any).registerA2UIActionTools((evt: unknown) => {
        receivedEvents.push(evt);
      });

      const callRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "call-ui",
        method: "tools/call",
        params: { name: "show_card" },
      });
      expect((callRes as any).result._meta["org.a2ui/ui"]).toEqual({
        resourceUri: "a2ui://card",
      });

      const actionRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "call-act",
        method: "tools/call",
        params: {
          name: "a2ui_action",
          arguments: {
            version: "1.0",
            action: {
              name: "approve",
              surfaceId: "mcp_surf_1",
              sourceComponentId: "btn_1",
              timestamp: "2026-01-01T00:00:00Z",
              context: {},
            },
          },
        },
      });
      expect((actionRes as any).result.isError).toBe(false);
      expect(receivedEvents).toHaveLength(1);
      expect(receivedEvents[0].action.name).toBe("approve");

      const errorRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "call-err",
        method: "tools/call",
        params: {
          name: "a2ui_error",
          arguments: {
            version: "1.0",
            error: {
              code: "VALIDATION_FAILED",
              path: "/components/0/text",
              message: "Bad field",
              surfaceId: "mcp_surf_1",
            },
          },
        },
      });
      expect((errorRes as any).result.isError).toBe(false);
      expect(receivedEvents).toHaveLength(2);
    });
  });

  describe("dynamic resource providers", () => {
    it("registers generic static resources via registerResource()", async () => {
      const server = createServer();
      (server as any).registerResource(
        {
          uri: "okf://static/guide",
          name: "Static Guide",
          description: "A static resource",
          mimeType: "text/markdown",
        },
        {
          uri: "okf://static/guide",
          mimeType: "text/markdown",
          text: "# Guide",
        },
      );

      const listRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r1",
        method: "resources/list",
      });
      expect((listRes as any).result.resources).toEqual([
        expect.objectContaining({
          uri: "okf://static/guide",
          name: "Static Guide",
          mimeType: "text/markdown",
        }),
      ]);

      const readRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r2",
        method: "resources/read",
        params: { uri: "okf://static/guide" },
      });
      expect((readRes as any).result.contents[0].text).toBe("# Guide");
    });

    it("merges dynamic providers in sorted URI order and deduplicates with static winning", async () => {
      const providerA = {
        listResources: async () => [
          {
            uri: "okf://default/zeta",
            name: "Zeta",
            mimeType: "text/markdown",
          },
          {
            uri: "okf://default/shared",
            name: "Dynamic Shared",
            mimeType: "text/markdown",
          },
        ],
        readResource: async (uri: string) =>
          uri === "okf://default/zeta"
            ? { uri, mimeType: "text/markdown", text: "zeta content" }
            : uri === "okf://default/shared"
              ? { uri, mimeType: "text/markdown", text: "dynamic shared" }
              : null,
      };
      const providerB = {
        listResources: async () => [
          {
            uri: "okf://default/alpha",
            name: "Alpha",
            mimeType: "text/markdown",
          },
        ],
        readResource: async (uri: string) =>
          uri === "okf://default/alpha"
            ? { uri, mimeType: "text/markdown", text: "alpha content" }
            : null,
      };

      const server = new McpServer({
        name: "dyn-res-server",
        resourceProvider: providerA,
      } as any);
      (server as any).addResourceProvider(providerB);
      (server as any).registerResource(
        {
          uri: "okf://default/shared",
          name: "Static Shared",
          mimeType: "text/markdown",
        },
        {
          uri: "okf://default/shared",
          mimeType: "text/markdown",
          text: "static shared",
        },
      );

      const listRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r3",
        method: "resources/list",
      });
      const resources = (listRes as any).result.resources;
      expect(resources.map((r: any) => r.uri)).toEqual([
        "okf://default/alpha",
        "okf://default/shared",
        "okf://default/zeta",
      ]);
      expect(resources[1].name).toBe("Static Shared");

      // Static wins on read
      const sharedRead = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r4",
        method: "resources/read",
        params: { uri: "okf://default/shared" },
      });
      expect((sharedRead as any).result.contents[0].text).toBe("static shared");

      // Falls back to dynamic provider
      const alphaRead = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r5",
        method: "resources/read",
        params: { uri: "okf://default/alpha" },
      });
      expect((alphaRead as any).result.contents[0].text).toBe("alpha content");

      // setResourceProvider replaces dynamic providers
      (server as any).setResourceProvider(providerB);
      const replacedList = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r6",
        method: "resources/list",
      });
      expect(
        (replacedList as any).result.resources.map((r: any) => r.uri),
      ).toEqual(["okf://default/alpha", "okf://default/shared"]);
    });

    it("returns InvalidParams when uri is missing or not found", async () => {
      const server = createServer();
      const missingRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r7",
        method: "resources/read",
        params: {},
      });
      expect((missingRes as any).error.code).toBe(
        MCP_ERROR_CODES.InvalidParams,
      );

      const unknownRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r8",
        method: "resources/read",
        params: { uri: "okf://default/missing" },
      });
      expect((unknownRes as any).error.code).toBe(
        MCP_ERROR_CODES.InvalidParams,
      );
    });

    it("warns and continues when a dynamic resource provider throws", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      const failingProvider = {
        listResources: async () => {
          throw new Error("list boom");
        },
        readResource: async () => {
          throw new Error("read boom");
        },
      };
      const healthyProvider = {
        listResources: async () => [
          {
            uri: "okf://default/ok",
            name: "OK",
            mimeType: "text/markdown",
          },
        ],
        readResource: async (uri: string) =>
          uri === "okf://default/ok"
            ? { uri, mimeType: "text/markdown", text: "healthy" }
            : null,
      };

      const server = new McpServer({
        name: "resilient-server",
        resourceProviders: [failingProvider, healthyProvider],
      } as any);

      const listRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r9",
        method: "resources/list",
      });
      expect((listRes as any).result.resources.map((r: any) => r.uri)).toEqual([
        "okf://default/ok",
      ]);

      const readRes = await server.handleRequest({
        jsonrpc: "2.0",
        id: "r10",
        method: "resources/read",
        params: { uri: "okf://default/ok" },
      });
      expect((readRes as any).result.contents[0].text).toBe("healthy");
      expect(warnSpy).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });
  });
});
