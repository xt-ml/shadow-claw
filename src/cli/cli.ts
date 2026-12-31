import { getProjectRoot } from "./utils/resolve-project-root.js";
import "./utils/suppress-warnings.js";

import { exec } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { Command } from "commander";

import { runBuild } from "./build/build.js";
import { runClientsCommand } from "./commands/clients.js";
import { runSendCommand } from "./commands/send.js";
import { runSendFileCommand } from "./commands/send-file.js";
import { runBackupCommand } from "./commands/backup.js";
import { runTasksCommand } from "./commands/tasks.js";
import { runPeerIdCommand } from "./commands/peer-id.js";
import { runJoinCommand } from "./commands/join.js";
import { runDoctorCommand } from "./commands/doctor.js";
import { runWebRtcListenCommand } from "./commands/webrtc-listen.js";
import { runMcpCommand } from "./commands/mcp.js";
import { runSkillsIndexCommand } from "./commands/skills-index.js";
import { resolveCacheDir } from "./utils/resolve-cache-dir.js";
import { runAgentCommand } from "./commands/agent.js";
import { runA2UICommand } from "./commands/a2ui.js";

const toolchainRoot = getProjectRoot(import.meta.url);

const terminationCleanups = new Set<(signal: string) => void>();
export function registerTerminationCleanup(
  fn: (signal: string) => void,
): () => boolean {
  if (typeof fn === "function") {
    terminationCleanups.add(fn);
    return () => terminationCleanups.delete(fn);
  }
  return () => false;
}

let isTerminating = false;
const handleTermination = (signal, exitCode) => {
  if (isTerminating) {
    process.exit(exitCode);
  }
  isTerminating = true;
  for (const cleanup of terminationCleanups) {
    try {
      cleanup(signal);
    } catch {}
  }
  process.stderr.write(`\nProcess interrupted (${signal}).\n`);
  process.exit(exitCode);
};

process.on("SIGINT", () => handleTermination("SIGINT", 130));
process.on("SIGTERM", () => handleTermination("SIGTERM", 143));
process.on("exit", () => {
  for (const cleanup of terminationCleanups) {
    try {
      cleanup("exit");
    } catch {}
  }
});

async function getPackageVersion() {
  try {
    const pkgPath = path.join(toolchainRoot, "package.json");
    const pkgStr = await readFile(pkgPath, "utf8");
    const pkg = JSON.parse(pkgStr);
    return pkg.version || "1.0.0";
  } catch {
    return "1.0.0";
  }
}

async function pathExists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function isA2AEnabled(options) {
  return Boolean(
    options.a2a ||
    ["1", "true", "yes"].includes(
      (process.env.SHADOWCLAW_A2A || "").toLowerCase().trim(),
    ),
  );
}

function openBrowser(url) {
  const start =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  try {
    exec(`${start} ${url}`);
  } catch {}
}

const version = await getPackageVersion();
const program = new Command();

program
  .name("shadow-claw")
  .description("Multi-runtime AI assistant and static site publisher")
  .version(version, "-V, --version", "Output the current version");

// ---------------------------------------------------------------------------
// DEVELOPMENT COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Development:");

// ---------------------------------------------------------------------------
// BUILD COMMAND
// ---------------------------------------------------------------------------
program
  .command("build")
  .description("Build the static site bundle for production or staging")
  .optionsGroup("Build Mode Options:")
  .option(
    "--prod, --production",
    "Build in production mode with minification and optimizations",
    false,
  )
  .option(
    "--prerender-pages <mode>",
    "Prerender page mode (all, auto, none)",
    "auto",
  )
  .option(
    "--copy-all-assets",
    "Copy entire assets/ directory into output",
    false,
  )
  .option(
    "--single-file",
    "Bundle static pages, configuration, and theme into a standalone single-file index.html",
    false,
  )
  .option(
    "--cdn <url>",
    "Base CDN URL to load runtime assets from for single-file builds (default: https://cdn.jsdelivr.net/npm/shadow-claw@<version>)",
  )
  .option(
    "--service-worker",
    "With --single-file, also emit service-worker.js that caches index.html and CDN runtime assets (must be served from the same origin as index.html)",
    false,
  )
  .optionsGroup("Path & Routing Options:")
  .option(
    "--origin <url>",
    "Canonical origin URL (e.g. https://user.github.io/repo/)",
  )
  .option("--base-path <path>", "URL base path prefix (e.g. /repo/)")
  .option(
    "--out-dir <dir>",
    "Output directory relative to content root",
    "dist/public",
  )
  .option("--content-root <dir>", "Content root directory", process.cwd())
  .action(async (options) => {
    try {
      const contentRoot = path.resolve(options.contentRoot || process.cwd());
      const isProduction = Boolean(
        options.prod ||
        options.production ||
        process.env.NODE_ENV === "production",
      );

      console.log(`Building ShadowClaw site from ${contentRoot}...`);
      await runBuild({
        contentRoot,
        toolchainRoot,
        outDir: options.outDir || "dist/public",
        isProduction,
        pagesOrigin: options.origin || process.env.PAGES_ORIGIN,
        basePath: options.basePath || process.env.PAGES_BASE_PATH,
        prerenderPages: options.prerenderPages,
        copyAllAssets: options.copyAllAssets,
        singleFile: Boolean(options.singleFile),
        cdn: options.cdn || process.env.SHADOWCLAW_CDN,
        serviceWorker: Boolean(options.serviceWorker),
      });
    } catch (err) {
      console.error("Build failed:", err);
      process.exit(1);
    }
  });

// ---------------------------------------------------------------------------
// DEV / RUN COMMAND
// ---------------------------------------------------------------------------
async function handleDev(portArg, options) {
  try {
    const contentRoot = path.resolve(options.contentRoot || process.cwd());
    const port = parseInt(
      portArg || options.port || process.env.PORT || "8888",
      10,
    );
    const host =
      options.host ||
      options.ip ||
      process.env.SHADOWCLAW_DEV_IP ||
      "127.0.0.1";
    const outDir = options.outDir || "dist/public";
    const distPublicDir = path.resolve(contentRoot, outDir);
    const resolvedCache = await resolveCacheDir({
      contentRoot,
      cacheDir: options.cacheDir,
      databaseDir: options.databaseDir,
      tmp: options.tmp || options.temp,
      yes: options.yes,
    });
    const cacheDir = resolvedCache.cacheDir;
    const databaseDir = resolvedCache.databaseDir;

    console.log(`Preparing ShadowClaw dev build for ${contentRoot}...`);
    await runBuild({
      contentRoot,
      toolchainRoot,
      outDir,
      isProduction: false,
      pagesOrigin: options.origin || process.env.PAGES_ORIGIN,
      basePath: options.basePath || process.env.PAGES_BASE_PATH,
      prerenderPages: options.prerenderPages || "auto",
      copyAllAssets: options.copyAllAssets,
    });

    const isDist = await pathExists(path.join(toolchainRoot, "dist/server.js"));
    const serverModulePath = isDist
      ? path.join(toolchainRoot, "dist/server.js")
      : path.join(toolchainRoot, "src/server/server.ts");

    process.env.SHADOWCLAW_ROOT_PATH = distPublicDir;
    process.env.SHADOWCLAW_CACHE_DIR = cacheDir;
    process.env.SHADOWCLAW_DATABASE_DIR = databaseDir;
    process.env.SHADOWCLAW_DEV_IP = host;

    const { startServer } = await import(serverModulePath);

    const allowedOrigins = new Set(
      (
        options.corsAllowOrigin ||
        process.env.SHADOWCLAW_CORS_ALLOWED_ORIGINS ||
        "https://xt-ml.github.io"
      )
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

    const isHttps = Boolean(
      options.https ||
      ["1", "true", "yes"].includes(
        (process.env.SHADOWCLAW_HTTPS || "").toLowerCase().trim(),
      ),
    );
    const certPath =
      options.cert ||
      (
        process.env.SHADOWCLAW_TLS_CERT ||
        process.env.SHADOWCLAW_CERT ||
        ""
      ).trim() ||
      undefined;
    const keyPath =
      options.key ||
      (
        process.env.SHADOWCLAW_TLS_KEY ||
        process.env.SHADOWCLAW_KEY ||
        ""
      ).trim() ||
      undefined;
    const sslDir = path.resolve(
      contentRoot,
      options.sslDir ||
        process.env.SHADOWCLAW_SSL_DIR ||
        process.env.SHADOWCLAW_TLS_DIR ||
        path.join(cacheDir, "tls"),
    );

    await startServer({
      port,
      bindHost: host,
      corsMode: options.corsMode || "localhost",
      allowedOrigins,
      verbose: Boolean(options.verbose),
      peerjs: Boolean(options.peerjs),
      a2aEnabled: isA2AEnabled(options),
      rootPath: distPublicDir,
      cacheDir,
      databaseDir,
      allowPrivateProxy: Boolean(options.allowPrivateProxy),
      https: isHttps,
      certPath,
      keyPath,
      sslDir,
    });

    const protocol = isHttps ? "https" : "http";
    const localUrl = `${protocol}://${host}:${port}`;
    if (options.open) {
      openBrowser(localUrl);
    }
  } catch (err) {
    console.error("Dev server error:", err);
    process.exit(1);
  }
}

program
  .command("dev [port]")
  .description("Build and launch the development server")
  .optionsGroup("Server & Network Options:")
  .option("-p, --port <port>", "Port to listen on (default: 8888)")
  .option("--host <host>", "Bind host/IP", "127.0.0.1")
  .option("--ip <host>", "Bind host/IP (alias)")
  .option("--open", "Automatically open default browser", false)
  .option("-v, --verbose", "Enable verbose request/proxy logging", false)
  .optionsGroup("Site & Build Options:")
  .option("--content-root <dir>", "Content root directory", process.cwd())
  .option(
    "--out-dir <dir>",
    "Output directory relative to content root",
    "dist/public",
  )
  .optionsGroup("Security & Proxy Options:")
  .option(
    "--cors-mode <mode>",
    "CORS policy: localhost | private | all",
    "localhost",
  )
  .option(
    "--allow-private-proxy",
    "Allow proxy to reach private/loopback addresses",
    false,
  )
  .option("--peerjs", "Enable built-in PeerJS signaling server", false)
  .option(
    "--a2a",
    "Enable A2A v1.0 agent card, JSON-RPC, and SSE endpoints",
    false,
  )
  .optionsGroup("TLS / HTTPS Options:")
  .option("--https", "Enable HTTPS dev server", false)
  .option("--cert <path>", "Path to existing TLS certificate file")
  .option("--key <path>", "Path to existing TLS private key file")
  .option(
    "--ssl-dir <path>",
    "Directory for TLS certificate generation/storage",
  )
  .optionsGroup("Storage & Database Options:")
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option(
    "--cache-dir <dir>",
    "Custom cache directory for databases, tokens, and logs",
  )
  .option(
    "--tmp, --temp",
    "Store cache and databases in system temporary directory",
    false,
  )
  .option(
    "-y, --yes",
    "Skip interactive cache directory prompt and use default .cache",
    false,
  )
  .action(handleDev);

program
  .command("run [port]")
  .description("Alias for dev: build and launch the development server")
  .optionsGroup("Server & Network Options:")
  .option("-p, --port <port>", "Port to listen on (default: 8888)")
  .option("--host <host>", "Bind host/IP", "127.0.0.1")
  .option("--ip <host>", "Bind host/IP (alias)")
  .option("--open", "Automatically open default browser", false)
  .option("-v, --verbose", "Enable verbose request/proxy logging", false)
  .optionsGroup("Site & Build Options:")
  .option("--content-root <dir>", "Content root directory", process.cwd())
  .option(
    "--out-dir <dir>",
    "Output directory relative to content root",
    "dist/public",
  )
  .optionsGroup("Security & Proxy Options:")
  .option(
    "--cors-mode <mode>",
    "CORS policy: localhost | private | all",
    "localhost",
  )
  .option(
    "--allow-private-proxy",
    "Allow proxy to reach private/loopback addresses",
    false,
  )
  .option("--peerjs", "Enable built-in PeerJS signaling server", false)
  .option(
    "--a2a",
    "Enable A2A v1.0 agent card, JSON-RPC, and SSE endpoints",
    false,
  )
  .optionsGroup("TLS / HTTPS Options:")
  .option("--https", "Enable HTTPS dev server", false)
  .option("--cert <path>", "Path to existing TLS certificate file")
  .option("--key <path>", "Path to existing TLS private key file")
  .option(
    "--ssl-dir <path>",
    "Directory for TLS certificate generation/storage",
  )
  .optionsGroup("Storage & Database Options:")
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option(
    "--cache-dir <dir>",
    "Custom cache directory for databases, tokens, and logs",
  )
  .option(
    "--tmp, --temp",
    "Store cache and databases in system temporary directory",
    false,
  )
  .option(
    "-y, --yes",
    "Skip interactive cache directory prompt and use default .cache",
    false,
  )
  .action(handleDev);

// ---------------------------------------------------------------------------
// SERVER COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Server:");

// ---------------------------------------------------------------------------
// SERVE COMMAND
// ---------------------------------------------------------------------------
program
  .command("serve [port]")
  .description(
    "Serve static files and start backend services (optional: --peerjs, --a2a)",
  )
  .optionsGroup("Server & Network Options:")
  .option("-p, --port <port>", "Port to listen on (default: 8888)")
  .option("--host <host>", "Bind host/IP", "127.0.0.1")
  .option(
    "--no-static",
    "Disable static file and UI serving (services-only mode)",
  )
  .option("--open", "Automatically open default browser", false)
  .option("-v, --verbose", "Enable verbose request/proxy logging", false)
  .optionsGroup("Site Options:")
  .option("--content-root <dir>", "Content root directory", process.cwd())
  .option(
    "--out-dir <dir>",
    "Output directory relative to content root",
    "dist/public",
  )
  .optionsGroup("Security & Proxy Options:")
  .option(
    "--cors-mode <mode>",
    "CORS policy: localhost | private | all",
    "localhost",
  )
  .option(
    "--allow-private-proxy",
    "Allow proxy to reach private/loopback addresses",
    false,
  )
  .option("--peerjs", "Enable built-in PeerJS signaling server", false)
  .option(
    "--a2a",
    "Enable A2A v1.0 agent card, JSON-RPC, and SSE endpoints",
    false,
  )
  .optionsGroup("TLS / HTTPS Options:")
  .option("--https", "Enable HTTPS dev server", false)
  .option("--cert <path>", "Path to existing TLS certificate file")
  .option("--key <path>", "Path to existing TLS private key file")
  .option(
    "--ssl-dir <path>",
    "Directory for TLS certificate generation/storage",
  )
  .optionsGroup("Storage & Database Options:")
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option(
    "--cache-dir <dir>",
    "Custom cache directory for databases, tokens, and logs",
  )
  .option(
    "--tmp, --temp",
    "Store cache and databases in system temporary directory",
    false,
  )
  .option(
    "-y, --yes",
    "Skip interactive cache directory prompt and use default .cache",
    false,
  )
  .action(async (portArg, options) => {
    try {
      const contentRoot = path.resolve(options.contentRoot || process.cwd());
      const port = parseInt(
        portArg || options.port || process.env.PORT || "8888",
        10,
      );
      const host =
        options.host ||
        options.ip ||
        process.env.SHADOWCLAW_DEV_IP ||
        "127.0.0.1";
      const outDir = options.outDir || "dist/public";
      const distPublicDir = path.resolve(contentRoot, outDir);
      const resolvedCache = await resolveCacheDir({
        contentRoot,
        cacheDir: options.cacheDir,
        databaseDir: options.databaseDir,
        tmp: options.tmp || options.temp,
        yes: options.yes,
      });
      const cacheDir = resolvedCache.cacheDir;
      const databaseDir = resolvedCache.databaseDir;
      const serveStatic = options.static !== false;

      if (
        serveStatic &&
        !(await pathExists(path.join(distPublicDir, "index.html")))
      ) {
        console.error(
          `Error: No index.html found in ${distPublicDir}. Run "shadow-claw build" first.`,
        );
        process.exit(1);
      }

      const isDist = await pathExists(
        path.join(toolchainRoot, "dist/server.js"),
      );
      const serverModulePath = isDist
        ? path.join(toolchainRoot, "dist/server.js")
        : path.join(toolchainRoot, "src/server/server.ts");

      process.env.SHADOWCLAW_ROOT_PATH = distPublicDir;
      process.env.SHADOWCLAW_CACHE_DIR = cacheDir;
      process.env.SHADOWCLAW_DATABASE_DIR = databaseDir;
      process.env.SHADOWCLAW_DEV_IP = host;

      const { startServer } = await import(serverModulePath);

      const allowedOrigins = new Set(
        (
          options.corsAllowOrigin ||
          process.env.SHADOWCLAW_CORS_ALLOWED_ORIGINS ||
          "https://xt-ml.github.io"
        )
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );

      const isHttps = Boolean(
        options.https ||
        ["1", "true", "yes"].includes(
          (process.env.SHADOWCLAW_HTTPS || "").toLowerCase().trim(),
        ),
      );
      const certPath =
        options.cert ||
        (
          process.env.SHADOWCLAW_TLS_CERT ||
          process.env.SHADOWCLAW_CERT ||
          ""
        ).trim() ||
        undefined;
      const keyPath =
        options.key ||
        (
          process.env.SHADOWCLAW_TLS_KEY ||
          process.env.SHADOWCLAW_KEY ||
          ""
        ).trim() ||
        undefined;
      const sslDir = path.resolve(
        contentRoot,
        options.sslDir ||
          process.env.SHADOWCLAW_SSL_DIR ||
          process.env.SHADOWCLAW_TLS_DIR ||
          path.join(cacheDir, "tls"),
      );

      await startServer({
        port,
        bindHost: host,
        corsMode: options.corsMode || "localhost",
        allowedOrigins,
        verbose: Boolean(options.verbose),
        peerjs: Boolean(options.peerjs),
        a2aEnabled: isA2AEnabled(options),
        rootPath: distPublicDir,
        cacheDir,
        databaseDir,
        allowPrivateProxy: Boolean(options.allowPrivateProxy),
        https: isHttps,
        certPath,
        keyPath,
        sslDir,
        serveStatic,
      });

      const protocol = isHttps ? "https" : "http";
      const localUrl = `${protocol}://${host}:${port}`;
      if (serveStatic && options.open) {
        openBrowser(localUrl);
      }
    } catch (err) {
      console.error("Serve error:", err);
      process.exit(1);
    }
  });

// ---------------------------------------------------------------------------
// SERVER / SERVICES / API COMMAND (Services-only mode)
// ---------------------------------------------------------------------------
async function handleServer(portArg, options) {
  try {
    const contentRoot = path.resolve(options.contentRoot || process.cwd());
    const port = parseInt(
      portArg || options.port || process.env.PORT || "8888",
      10,
    );
    const host =
      options.host ||
      options.ip ||
      process.env.SHADOWCLAW_DEV_IP ||
      "127.0.0.1";
    const resolvedCache = await resolveCacheDir({
      contentRoot,
      cacheDir: options.cacheDir,
      databaseDir: options.databaseDir,
      tmp: options.tmp || options.temp,
      yes: options.yes,
    });
    const cacheDir = resolvedCache.cacheDir;
    const databaseDir = resolvedCache.databaseDir;

    const isDist = await pathExists(path.join(toolchainRoot, "dist/server.js"));
    const serverModulePath = isDist
      ? path.join(toolchainRoot, "dist/server.js")
      : path.join(toolchainRoot, "src/server/server.ts");

    process.env.SHADOWCLAW_CACHE_DIR = cacheDir;
    process.env.SHADOWCLAW_DATABASE_DIR = databaseDir;
    process.env.SHADOWCLAW_DEV_IP = host;
    process.env.SHADOWCLAW_SERVE_STATIC = "false";

    const { startServer } = await import(serverModulePath);

    const allowedOrigins = new Set(
      (
        options.corsAllowOrigin ||
        process.env.SHADOWCLAW_CORS_ALLOWED_ORIGINS ||
        "https://xt-ml.github.io"
      )
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

    const isHttps = Boolean(
      options.https ||
      ["1", "true", "yes"].includes(
        (process.env.SHADOWCLAW_HTTPS || "").toLowerCase().trim(),
      ),
    );
    const certPath =
      options.cert ||
      (
        process.env.SHADOWCLAW_TLS_CERT ||
        process.env.SHADOWCLAW_CERT ||
        ""
      ).trim() ||
      undefined;
    const keyPath =
      options.key ||
      (
        process.env.SHADOWCLAW_TLS_KEY ||
        process.env.SHADOWCLAW_KEY ||
        ""
      ).trim() ||
      undefined;
    const sslDir = path.resolve(
      contentRoot,
      options.sslDir ||
        process.env.SHADOWCLAW_SSL_DIR ||
        process.env.SHADOWCLAW_TLS_DIR ||
        path.join(cacheDir, "tls"),
    );

    await startServer({
      port,
      bindHost: host,
      corsMode: options.corsMode || "localhost",
      allowedOrigins,
      verbose: Boolean(options.verbose),
      peerjs: Boolean(options.peerjs),
      a2aEnabled: isA2AEnabled(options),
      rootPath: "",
      cacheDir,
      databaseDir,
      controlToken:
        options.controlToken ||
        process.env.SHADOWCLAW_CONTROL_TOKEN ||
        undefined,
      allowPrivateProxy: Boolean(options.allowPrivateProxy),
      https: isHttps,
      certPath,
      keyPath,
      sslDir,
      serveStatic: false,
    });
  } catch (err) {
    console.error("Server error:", err);
    process.exit(1);
  }
}

program
  .command("server [port]")
  .aliases(["services", "api"])
  .description(
    "Start backend services (HTTP MCP, control plane, scheduler, and proxy) without serving static files (optional: --peerjs, --a2a; aliases: services, api)",
  )
  .optionsGroup("Server & Network Options:")
  .option("-p, --port <port>", "Port to listen on (default: 8888)")
  .option("--host <host>", "Bind host/IP", "127.0.0.1")
  .option("--ip <host>", "Bind host/IP (alias)")
  .option("-v, --verbose", "Enable verbose request/proxy logging", false)
  .optionsGroup("Security & Proxy Options:")
  .option(
    "--cors-mode <mode>",
    "CORS policy: localhost | private | all",
    "localhost",
  )
  .option(
    "--cors-allow-origin <origin>",
    "Explicit allowed origins (comma-separated)",
  )
  .option(
    "--control-token <token>",
    "Secret token for control-plane authentication",
  )
  .option("--peerjs", "Enable built-in PeerJS signaling server", false)
  .option(
    "--a2a",
    "Enable A2A v1.0 agent card, JSON-RPC, and SSE endpoints",
    false,
  )
  .option(
    "--allow-private-proxy",
    "Allow proxy to reach private/loopback addresses",
    false,
  )
  .optionsGroup("TLS / HTTPS Options:")
  .option("--https", "Enable HTTPS server", false)
  .option("--cert <path>", "Path to existing TLS certificate file")
  .option("--key <path>", "Path to existing TLS private key file")
  .option(
    "--ssl-dir <path>",
    "Directory for TLS certificate generation/storage",
  )
  .optionsGroup("Storage & Database Options:")
  .option("--content-root <dir>", "Content root directory", process.cwd())
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option(
    "--cache-dir <dir>",
    "Custom cache directory for databases, tokens, and logs",
  )
  .option(
    "--tmp, --temp",
    "Store cache and databases in system temporary directory",
    false,
  )
  .option(
    "-y, --yes",
    "Skip interactive cache directory prompt and use default .cache",
    false,
  )
  .action(handleServer);

// ---------------------------------------------------------------------------
// MCP COMMAND
// ---------------------------------------------------------------------------
program
  .command("mcp")
  .description(
    "Start the standalone MCP server only (does not start backend services, PeerJS, or A2A)",
  )
  .optionsGroup("MCP Protocol Options:")
  .option("--mcp-transport <transport>", "MCP transport: stdio | http", "stdio")
  .option(
    "--relay-client-tools",
    "Discover and relay tools from connected browser clients",
    true,
  )
  .option("--no-relay-client-tools", "Disable relaying browser client tools")
  .optionsGroup("Target Client Options:")
  .option("--client <id>", "Target client ID (defaults to first active client)")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port or HTTP MCP port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option(
    "--transport <transport>",
    "Control plane client transport: http | webrtc",
    "http",
  )
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option(
    "--local-tools",
    "Expose headless CLI agent tools (read_file, write_file, bash, git_*, etc.)",
    true,
  )
  .option("--no-local-tools", "Disable exposing headless CLI agent tools")
  .option(
    "--tool-prefix <prefix>",
    "Tool prefix style for local tools: local | none | shadowclaw (default: local)",
    "local",
  )
  .optionsGroup("Workspace & Local Agent Tools Options:")
  .option(
    "--workspace <dir>",
    "Workspace directory for local tools (default: current working directory)",
  )
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option(
    "--group <groupId>",
    "Conversation group ID for local tools (default: server:main)",
  )
  .option(
    "--tools <tools>",
    "Comma-separated list of local agent tools to expose (default: all headless-safe tools)",
  )
  .option("--tools-profile <name>", "Tools profile to activate for local tools")
  .option(
    "--allow-internet, --internet-access",
    "Allow full internet access for local Bash and JavaScript tools",
  )
  .action(async (options) => {
    await runMcpCommand(options);
  });

// ---------------------------------------------------------------------------
// CONTROL PLANE & CLIENT BRIDGE COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Control Plane & Client Bridge:");

program
  .command("clients")
  .description("List connected / registered browser and Electron clients")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option("--transport <transport>", "Transport to use: http | webrtc", "http")
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option(
    "--renew-peer-id",
    "Renew WebRTC CLI peer ID before connecting",
    false,
  )
  .option("--cache-dir <dir>", "Custom cache directory")
  .action(async (options) => {
    await runClientsCommand(options);
  });

program
  .command("send <message>")
  .description("Send a message/prompt to a connected client or peer agent")
  .optionsGroup("Target Options:")
  .option("--client <id>", "Target client ID (defaults to first available)")
  .option("--group <groupId>", "Target conversation group ID")
  .option("-f, --file <path>", "Attach a local file to send with the message")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option("--transport <transport>", "Transport to use: http | webrtc", "http")
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option("--renew-peer-id", "Renew WebRTC CLI peer ID before sending", false)
  .option("--cache-dir <dir>", "Custom cache directory")
  .option(
    "--timeout <seconds>",
    "Timeout in seconds to wait for response",
    "120",
  )
  .option("--json", "Output response payload as JSON", false)
  .action(async (message, options) => {
    await runSendCommand(message, options);
  });

program
  .command("a2ui <subcommand> [file]")
  .description(
    "Validate, send, or render A2UI v1.0 streams (validate | send | render)",
  )
  .optionsGroup("Target Options:")
  .option("--client <id>", "Target browser client ID")
  .option("--group <groupId>", "Target conversation group ID")
  .option("--transport <transport>", "Transport: http | webrtc", "http")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option("--renew-peer-id", "Renew WebRTC CLI peer ID", false)
  .option("--cache-dir <dir>", "Custom cache directory")
  .option("--wait", "Stream inbound A2UI actions as JSONL after sending", false)
  .option(
    "--strict",
    "Require strict canonical A2UI v1.0 without auto-upgrade",
    false,
  )
  .option("--no-color", "Disable ANSI color output in TTY renderer")
  .option(
    "--non-interactive",
    "Render surface snapshot without interactive prompt",
    false,
  )
  .option("--timeout <seconds>", "Command timeout in seconds", "30")
  .option("-q, --quiet", "Suppress non-error status output", false)
  .action(async (subcommand, file, options) => {
    await runA2UICommand(subcommand, file, options);
  });

program
  .command("send-file <file>")
  .description(
    "Transfer a file to a connected peer or client over WebRTC or HTTP",
  )
  .optionsGroup("Target Options:")
  .option("--client <id>", "Target client ID (defaults to first available)")
  .option(
    "--prompt <prompt>",
    "Accompanying prompt or instructions for the receiving agent",
  )
  .option("--name <fileName>", "Override remote file name")
  .option("--group <groupId>", "Target conversation group ID")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option(
    "--transport <transport>",
    "Transport to use: http | webrtc",
    "webrtc",
  )
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option("--renew-peer-id", "Renew WebRTC CLI peer ID before sending", false)
  .option("--cache-dir <dir>", "Custom cache directory")
  .option(
    "--timeout <seconds>",
    "Transfer and execution timeout in seconds",
    "120",
  )
  .option("--json", "Output response payload as JSON", false)
  .action(async (file, options) => {
    await runSendFileCommand(file, options);
  });

program
  .command("tasks")
  .description("List scheduled tasks on a connected client")
  .optionsGroup("Target Options:")
  .option("--client <id>", "Target client ID")
  .option("--group <groupId>", "Filter tasks by conversation group ID")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option("--transport <transport>", "Transport to use: http | webrtc", "http")
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option(
    "--renew-peer-id",
    "Renew WebRTC CLI peer ID before connecting",
    false,
  )
  .option("--cache-dir <dir>", "Custom cache directory")
  .action(async (options) => {
    await runTasksCommand(options);
  });

program
  .command("backup [action]")
  .description(
    "Trigger or manage client workspace backups (trigger | list | delete)",
  )
  .optionsGroup("Target Options:")
  .option("--client <id>", "Client ID")
  .option("--backup-id <id>", "Backup ID (for delete)")
  .option("--group <groupId>", "Specific workspace group ID")
  .optionsGroup("Control Plane Connection Options:")
  .option("--host <host>", "Control plane host")
  .option("--port <port>", "Control plane port")
  .option("--token <token>", "Control token")
  .option("--https", "Connect to server via HTTPS", false)
  .option("-k, --insecure", "Allow self-signed TLS certificates", true)
  .optionsGroup("Transport & Peer Options:")
  .option("--transport <transport>", "Transport to use: http | webrtc", "http")
  .option("--peer-id <id>", "Custom WebRTC CLI peer ID")
  .option(
    "--renew-peer-id",
    "Renew WebRTC CLI peer ID before connecting",
    false,
  )
  .option("--cache-dir <dir>", "Custom cache directory")
  .action(async (action, options) => {
    await runBackupCommand(action || "trigger", options);
  });

// ---------------------------------------------------------------------------
// WEBRTC COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("WebRTC:");

program
  .command("webrtc [action] [customId]")
  .summary(
    "Manage WebRTC CLI configuration and peer identity (.cache/cli-peer-id)",
  )
  .description(
    "Manage WebRTC CLI configuration and peer identity (.cache/cli-peer-id)\n\n" +
      "  Actions:\n" +
      "    (default)  Show or generate the CLI peer ID\n" +
      "    listen     Register as a live PeerJS peer — browser tabs can then\n" +
      "               connect directly without a control-plane connection",
  )
  .optionsGroup("Identity Options:")
  .option(
    "-r, --renew",
    "Force renewal / generation of a new WebRTC CLI peer ID",
  )
  .option("--set <id>", "Set a specific custom WebRTC CLI peer ID")
  .option("--cache-dir <dir>", "Custom cache directory (defaults to .cache)")
  .option("-q, --quiet", "Output only the peer ID string")
  .option("--json", "Output peer ID and file path as JSON")
  .optionsGroup("Signaling & Listener Options (for listen action):")
  .option("--host <host>", "PeerJS signaling server host (for listen)")
  .option("--port <port>", "PeerJS signaling server port (for listen)", "8888")
  .option("--path <path>", "PeerJS signaling server path (for listen)", "/")
  .option(
    "--secure",
    "Use TLS (wss://) for the signaling server (for listen)",
    false,
  )
  .option(
    "--https",
    "Alias for --secure: use TLS (wss://) for the signaling server",
    false,
  )
  .option(
    "--trusted-peer <id>",
    "Accept connections only from this peer ID (repeatable, for listen)",
    (v: string, prev: string[] | undefined) => (prev ? [...prev, v] : [v]),
    [] as string[],
  )
  .option("--verbose", "Verbose connection logging (for listen)", false)
  .option("--renew-peer-id", "Renew CLI peer ID before listening", false)
  .option(
    "-k, --insecure",
    "Allow self-signed TLS certificates for the signaling server (wss://)",
    true,
  )
  .optionsGroup("Agent & Orchestration Options (for listen action):")
  .option(
    "--agent",
    "Enable agent orchestration loop for incoming prompts (default: true)",
    true,
  )
  .option("--no-agent", "Disable agent orchestration loop for incoming prompts")
  .option("--model <model>", "Model name for the listening agent")
  .option("--provider <provider>", "LLM provider ID for the listening agent")
  .option("--api-key <key>", "API key for the listening agent")
  .option(
    "--system-prompt <text>",
    "Override system prompt for the listening agent",
  )
  .option(
    "--system-prompt-file <file>",
    "Load system prompt from file for the listening agent",
  )
  .option(
    "--tools <tools>",
    "Comma-separated list of tools to enable for the listening agent",
  )
  .option("--workspace <dir>", "Workspace directory for the listening agent")
  .option("--transfers-dir <dir>", "Directory to store received files")
  .option(
    "--allow-internet",
    "Allow internet access for bash and javascript tools",
  )
  .action(async (action, customId, options) => {
    if (action === "listen") {
      await runWebRtcListenCommand(options);
      return;
    }
    const opts = { ...options };
    if (customId && !opts.set) {
      opts.set = customId;
    }
    await runPeerIdCommand(action, opts);
  });

program
  .command("doctor")
  .description(
    "Diagnose WebRTC, STUN/NAT, mDNS, and post-quantum crypto readiness",
  )
  .option("--cache-dir <dir>", "Override cache directory for CLI peer config")
  .option("--stun <host:port>", "Custom STUN server for NAT probe")
  .option("--skip-network", "Skip outbound STUN reachability probe", false)
  .option("--json", "Output diagnostic report as JSON", false)
  .option("-q, --quiet", "Suppress non-error output", false)
  .action(async (options) => {
    try {
      await runDoctorCommand({
        ...options,
        cacheDir: resolveCacheDir(options),
      });
    } catch (err: any) {
      console.error(err?.message || String(err));
      process.exit(1);
    }
  });

program
  .command("join <url>")
  .description(
    "Parse and apply a ShadowClaw ?join=, ?peer=, or ?room= invite URL",
  )
  .option(
    "--accept-server",
    "Accept a custom PeerJS signaling server specified in the invite URL",
    false,
  )
  .option("--cache-dir <dir>", "Override cache directory for CLI peer config")
  .option(
    "--dry-run",
    "Parse and display the invite without writing config",
    false,
  )
  .option("--json", "Output parsed result as JSON", false)
  .option("-q, --quiet", "Suppress non-error output", false)
  .action(async (url, options) => {
    try {
      await runJoinCommand(url, {
        ...options,
        cacheDir: resolveCacheDir(options),
      });
    } catch (err: any) {
      console.error(err?.message || String(err));
      process.exit(1);
    }
  });

program
  .command("peer-id [action] [customId]")
  .alias("webrtc-peer-id")
  .description(
    "Get, generate, or renew the WebRTC CLI peer ID stored in .cache/cli-peer-id",
  )
  .optionsGroup("Identity Options:")
  .option(
    "-r, --renew",
    "Force renewal / generation of a new WebRTC CLI peer ID",
  )
  .option("--set <id>", "Set a specific custom WebRTC CLI peer ID")
  .option("--cache-dir <dir>", "Custom cache directory (defaults to .cache)")
  .option("-q, --quiet", "Output only the peer ID string")
  .option("--json", "Output peer ID and file path as JSON")
  .action(async (action, customId, options) => {
    const opts = { ...options };
    if (customId && !opts.set) {
      opts.set = customId;
    }
    await runPeerIdCommand(action, opts);
  });

// ---------------------------------------------------------------------------
// PROJECT & PROTOCOL COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Project:");

program
  .command("init [dir]")
  .description(
    "Initialize a new ShadowClaw content template in the specified directory",
  )
  .option(
    "--preset <name>",
    "Template preset: standard | kiosk-x11 | kiosk-terminal | kiosk-web | knowledge-hub",
  )
  .option("--kiosk", "Scaffold a WebVM X11 kiosk application template", false)
  .option(
    "--kiosk-surface <type>",
    "Primary kiosk surface: x11 | terminal | web",
  )
  .option("--kiosk-chrome <style>", "Kiosk window chrome: window | frameless")
  .option(
    "--kiosk-titlebar <mode>",
    "Kiosk titlebar mode: visible | hidden | auto-hide",
  )
  .option(
    "--kiosk-titlebar-delay <ms>",
    "Delay in ms before auto-hiding kiosk titlebar",
  )
  .option(
    "--kiosk-buttons <list>",
    "Comma-separated kiosk titlebar buttons (audio,minimize,maximize,fullscreen,close,exit,apps) or 'none'",
  )
  .option("--allow-exit", "Allow ?kiosk=0 / hotkey escape hatch", true)
  .option("--no-allow-exit", "Disable kiosk escape hatch")
  .option(
    "--recipe <ref>",
    "Built-in recipe name (e.g. xeyes), local file, or URL (repeatable)",
    (val: string, prev: string[] = []) => [...prev, val],
  )
  .option("--apk <pkgs>", "Comma-separated Alpine APK packages to install")
  .option("--entrypoint <cmd>", "Guest command to launch on boot")
  .option("--check <cmd>", "Fast guest check command for binary presence")
  .option(
    "--include-file <spec>",
    "Include local file in recipe as <src>:<dest>[:<mode>] (repeatable)",
    (val: string, prev: string[] = []) => [...prev, val],
  )
  .option("--vm-engine <engine>", "WebVM backend engine: unkernel | v86")
  .option(
    "--vm-net-provision <mode>",
    "Provisioning network mode: packages | auto | wisp | gateway | off",
  )
  .option(
    "--vm-net-runtime <mode>",
    "Runtime network mode: off | packages | auto | wisp | gateway",
  )
  .option("--vm-disk <mode>", "Data disk mode: persistent | ephemeral | off")
  .option("--vm-disk-size <GiB>", "Data disk virtual size in GiB (4-32)")
  .option("--vm-memory <MiB>", "Guest RAM in MiB (auto or 256-2048)")
  .option("--vm-asset-base <url>", "Custom Unkernel asset base URL")
  .option("--vm-precache", "Pre-cache Unkernel runtime assets offline", false)
  .option("--x11-transport <type>", "X11 relay transport: tcp | unix")
  .option("--no-audio", "Disable WebVM audio forwarding")
  .option("--title <text>", "Site / kiosk application title")
  .option("--description <text>", "Site / kiosk application description")
  .option("--site-url <url>", "Canonical site URL")
  .option(
    "--single-file",
    "Configure template build script for --single-file --service-worker",
    false,
  )
  .option("-y, --yes", "Accept defaults without prompting", false)
  .option("-q, --quiet", "Suppress informational output", false)
  .action(async (dirArg, options) => {
    try {
      const { runInitCommand } = await import("./commands/init.js");
      await runInitCommand(dirArg, options);
    } catch (err) {
      console.error("Init failed:", err);
      process.exit(1);
    }
  });

program
  .command("recipe <action> [target]")
  .description(
    "Validate, export (dockerfile | cloud-init | devcontainer | shell), or import portable WebVM recipes",
  )
  .option(
    "-f, --format <format>",
    "Export format: dockerfile | cloud-init | devcontainer | shell",
    "dockerfile",
  )
  .option("-o, --output <file>", "Write exported output to a file")
  .option("--dir <dir>", "Destination recipes directory for import")
  .option("-q, --quiet", "Suppress informational output", false)
  .action(async (action, target, options) => {
    try {
      const { runRecipeCommand } = await import("./commands/recipe.js");
      const code = await runRecipeCommand(action, target, options);
      if (code !== 0) {
        process.exit(code);
      }
    } catch (err) {
      console.error("Recipe command failed:", err);
      process.exit(1);
    }
  });

program
  .command("okf <action> [target]")
  .description(
    "Initialize, add concepts to, validate, index, or list Open Knowledge Format (OKF v0.3) bundles (default: .agents/knowledge)",
  )
  .option(
    "--dir <dir>",
    "Bundle directory override (required for non-default add)",
  )
  .option("--id <id>", "Concept ID (for add)")
  .option("--title <title>", "Bundle or concept title (for init/add/index)")
  .option(
    "--description <desc>",
    "Bundle or concept description (for init/add/index)",
  )
  .option("--type <type>", "Concept type (for add/list)")
  .option("--tag <tag>", "Filter concepts by tag (for list)")
  .option("--tags <tags>", "Comma-separated tags (for add)")
  .option("--status <status>", "Lifecycle status (for add/list)")
  .option("--resource <uri>", "Described asset URI (for add)")
  .option(
    "--stale-after <iso>",
    "RFC 3339 expiration timestamp with UTC offset (for add)",
  )
  .option("--body <text>", "Markdown body content (for add)")
  .option("--no-index", "Skip regenerating index.md (for add)")
  .option("--no-log", "Skip appending to log.md (for add)")
  .option("--stale", "Show only stale concepts (for list)", false)
  .option("--strict", "Treat warnings as errors (for validate)", false)
  .option("--force", "Overwrite existing files (for init/add)", false)
  .option("--json", "Output structured JSON", false)
  .option("--stdout", "Print generated index.md to stdout", false)
  .option("--no-write", "Skip writing index.md to disk")
  .option("-q, --quiet", "Suppress informational output", false)
  .action(async (action, target, options) => {
    try {
      const { runOkfCommand } = await import("./commands/okf.js");
      const code = await runOkfCommand(action, target, options);
      if (code !== 0) {
        process.exit(code);
      }
    } catch (err) {
      console.error("OKF command failed:", err);
      process.exit(1);
    }
  });

program
  .command("icons [dir]")
  .description(
    "Generate or refresh template-specific favicon.svg, favicon.ico, apple-touch-icon.png, and PWA PNG icons (48..1024)",
  )
  .option(
    "--out-dir <dir>",
    "Target icons directory relative to content root (default: pages/resources/assets/icons)",
  )
  .option(
    "--force",
    "Regenerate all raster PNG and ICO files from the primary SVG/PNG icon source",
    false,
  )
  .action(async (dirArg, options) => {
    try {
      const targetRoot = path.resolve(dirArg || process.cwd());
      const { getSiteConfigCandidates } =
        await import("./build/utils/get-site-config-candidates.js");
      const { findFirstExistingPath } =
        await import("./build/utils/find-first-existing-path.js");
      const { ensureTemplateIconSet } =
        await import("./site-config/generate-icons.js");

      const configCandidate = await findFirstExistingPath(
        getSiteConfigCandidates(targetRoot),
      );
      let config: any = {};
      if (configCandidate) {
        try {
          config = JSON.parse(await readFile(configCandidate, "utf8"));
        } catch {}
      }

      const outRel = options.outDir || "pages/resources/assets/icons";
      const targetIconsDir = path.resolve(targetRoot, outRel);
      const result = await ensureTemplateIconSet({
        targetIconsDir,
        searchDirs: [
          targetIconsDir,
          path.join(targetRoot, "pages/resources"),
          path.join(targetRoot, "assets/icons"),
          path.join(targetRoot, "pages/main"),
          targetRoot,
        ],
        config,
        forceOverwriteAll: Boolean(options.force),
      });

      if (!result.canvasAvailable && options.force) {
        console.error(
          "Cannot regenerate icons with --force because the optional 'canvas' package is not installed. Install it (e.g. `npm install --no-save canvas`) or run from a ShadowClaw checkout with devDependencies installed.",
        );
        process.exit(1);
      }
      if (!result.canvasAvailable && result.skippedFiles.length > 0) {
        console.warn(
          `Skipped ${result.skippedFiles.length} raster icon file(s) because optional 'canvas' dependency is unavailable.`,
        );
      }

      console.log(
        `Generated ${result.generatedFiles.length} icon file(s) in ${targetIconsDir} (source: ${result.sourceType}).`,
      );
    } catch (err) {
      console.error("Failed to generate icons:", err);
      process.exit(1);
    }
  });

program
  .command("skills [action] [args...]")
  .description(
    "Manage Agent Skills via npx skills or ShadowClaw workspace (list | add | remove | find | init | sync | update | check | restore)",
  )
  .option(
    "--workspace <dir>",
    "Workspace directory (default: current working directory)",
    process.cwd(),
  )
  .option("--skills <skills>", "Comma-separated list of skill names to filter")
  .option("--overwrite", "Overwrite existing skills during import/sync", false)
  .option("-y, --yes", "Skip interactive confirmation prompts", false)
  .option("-q, --quiet", "Suppress non-error output", false)
  .action(async (action, args, options) => {
    const subargs = action ? [action, ...(args || [])] : [];
    await runAgentCommand("skills", subargs, {
      ...options,
      workspace: options.workspace || process.cwd(),
    });
  });

program
  .command("skills:index [dir]")
  .alias("agent-skills")
  .alias("agent:skills")
  .description(
    "Generate or update .well-known/agent-skills/index.json per the Agent Skills Discovery RFC",
  )
  .optionsGroup("Output & Path Options:")
  .option(
    "--out-dir <dir>",
    "Output directory relative to content root (default: .well-known/agent-skills)",
  )
  .option("--out-file <file>", "Explicit destination path for index.json")
  .option(
    "--metadata-root <dir>",
    "Directory to read site metadata from (default: content root)",
  )
  .option(
    "--config <file>",
    "Explicit path to shadow-claw.config.json or site-config.json",
  )
  .optionsGroup("Generation Options:")
  .option(
    "--bundled",
    "Include and materialize bundled ShadowClaw skills in index and .agents/skills",
    false,
  )
  .option("--no-bundled", "Exclude bundled ShadowClaw skills from index")
  .option("--stdout", "Print generated index.json to stdout", false)
  .option("--no-write", "Skip writing file to disk")
  .action(async (dir, options) => {
    try {
      await runSkillsIndexCommand(dir, options);
    } catch (err) {
      console.error("Failed to generate skills index:", err);
      process.exit(1);
    }
  });

// ---------------------------------------------------------------------------
// HEADLESS AGENT COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Headless Agent:");

program
  .command("agent [action] [args...]")
  .description(
    "Run the headless CLI agent (init | model | skills | tools | tool | skill | import | run | clear | listen)",
  )
  .optionsGroup("Agent Options:")
  .option(
    "--workspace <dir>",
    "Workspace directory (default: isolated sandbox in temporary directory)",
  )
  .option("--database-dir <dir>", "Directory where SQLite databases are stored")
  .option("--cache-dir <dir>", "Custom cache directory for databases and logs")
  .option(
    "--tmp, --temp",
    "Store cache, token, and databases in OS temporary directory",
  )
  .option(
    "-y, --yes",
    "Skip interactive cache directory prompt and accept defaults",
  )
  .option("--group <groupId>", "Conversation group ID", "server:main")
  .option("--provider <provider>", "LLM provider ID")
  .option("--model <model>", "Model name")
  .option(
    "--download",
    "Prewarm and download the model during agent init or execution",
    false,
  )
  .option("--api-key <key>", "API key")
  .option("--base-url <url>", "Base URL for LLM provider API endpoint")
  .option("-v, --verbose", "Enable verbose execution logging", false)
  .option(
    "--allow-internet, --internet-access",
    "Allow full internet access for Bash and JavaScript tools (sets vm_bash_full_internet_access)",
  )
  .option(
    "-o, --output <file>",
    "Write command output to a file instead of stdout",
  )
  .option(
    "-f, --file <path>",
    "Attach a local file to the prompt for `agent run` (repeatable)",
    (value: string, previous: string[] = []) => [...previous, value],
  )
  .option(
    "--max-image-size <MB>",
    "Max image size in MB for inline base64 encoding (default: 3). Images larger than this fall back to a text reference.",
    parseFloat,
  )
  .option(
    "--stream",
    "Stream response tokens to stdout as they arrive (default: true)",
    true,
  )
  .option("--no-stream", "Disable streaming response tokens to stdout")
  .option(
    "--no-history",
    "Do not load prior conversation history for `agent run`",
  )
  .option(
    "--progress",
    "Show progress bar during model downloads (default: true)",
    true,
  )
  .option("--no-progress", "Disable download progress bar")
  .option(
    "--system-prompt <text>",
    "Override system prompt with inline text (pass empty string or 'none' to disable)",
  )
  .option(
    "--no-system-prompt",
    "Disable system prompt completely for pure text completion",
  )
  .option(
    "--system-prompt-file <file>",
    "Load system prompt from a text or markdown file",
  )
  .option(
    "--tools <tools>",
    "Comma-separated list of tools to enable or import (e.g. bash,read_file)",
  )
  .option("--no-tools", "Disable all tools for pure text completion")
  .option(
    "--skills <skills>",
    "Comma-separated list of skills to filter or import",
  )
  .option("--scripts <scripts>", "Comma-separated list of scripts to import")
  .option(
    "--all",
    "Import all tools, skills, and scripts from discovery manifest",
    false,
  )
  .option(
    "--overwrite",
    "Overwrite existing skills, tools, or scripts during import",
    false,
  )
  .option(
    "--auto-enable",
    "Automatically enable imported declarative tools (default: true)",
    true,
  )
  .option(
    "--no-auto-enable",
    "Do not automatically enable imported declarative tools",
  )
  .option(
    "--tools-profile <name>",
    "Tools profile to activate (e.g. __builtin_default)",
  )
  .option(
    "-r, --remote",
    "List or search available models from Hugging Face onnx-community repository",
    false,
  )
  .option(
    "--huggingface, --hf",
    "Alias for --remote to query Hugging Face",
    false,
  )
  .option("--query <query>", "Filter models by search query")
  .option(
    "--a2ui <mode>",
    "Enable A2UI renderer sink in headless mode: tty | http | webrtc | none",
  )
  .option("--a2ui-client <id>", "Target client ID for --a2ui http|webrtc")
  .option("-q, --quiet", "Suppress all non-error output", false)
  .action(async (action, args, options) => {
    await runAgentCommand(action, args, options);
  });

// ---------------------------------------------------------------------------
// HELP & UTILITY COMMANDS
// ---------------------------------------------------------------------------
program.commandsGroup("Help & Utility:");
program.helpCommand("help [command]", "display help for command");

export async function main(argv: string[] = process.argv): Promise<void> {
  await program.parseAsync(argv);
}

export { program };
