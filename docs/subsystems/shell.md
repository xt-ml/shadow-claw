# Shell Subsystem

> A sandboxed POSIX-compliant shell environment powered by `just-bash`,
> providing an AST-based interpreter and over 100 Unix-style commands.

Browser shell commands use `just-bash` by default. WebVM is optional and can
be enabled in **Settings → Environment → WebVM**; Unkernel is its default
backend, with v86 available for compatibility. The interactive WebVM terminal
requires WebVM to be enabled.

**Source:** `src/shell/shell.ts` · `src/shell/fs.ts`

## Architecture

```mermaid
flowchart TD
  A["executeShell(command)"] --> B["createFileSystem()"]
  B --> C["Instantiate new Bash({ fs, network })"]
  C --> D["bash.exec(command, { env })"]
  D --> E["AST Parser & Evaluator"]
  E --> F["Builtin Command Execution"]
  E --> G["ShadowClawFileSystem (Bridge)"]
  G --> H["InMemoryFs (just-bash)"]
  H <--> I["Storage (OPFS / File System Access API)"]
  F --> J["Stdout / Stderr / Exit Code"]
  J --> K["Return ShellResult"]
```

## Entry Point

`executeShell` is the primary entry point for running shell commands against the workspace:

```ts
export async function executeShell(
  db: ShadowClawDatabase,
  command: string,
  groupId: string,
  env: Record<string, string> = {},
  timeoutSec = 30,
  allowFullInternetAccess = false,
): Promise<ShellResult> {
  const fs = await createFileSystem(db, groupId);
  const bash = new Bash({
    fs,
    network: {
      dangerouslyAllowFullInternetAccess: allowFullInternetAccess,
      denyPrivateRanges: !allowFullInternetAccess,
    },
  });

  const controller =
    Number.isFinite(timeoutSec) && timeoutSec > 0
      ? new AbortController()
      : undefined;
  // ...aborts controller after timeoutSec * 1000 ms

  const result = await bash.exec(command, {
    env: {
      HOME: "/home/user",
      PATH: "/usr/bin:/bin",
      PWD: "/home/user",
      ...env,
    },
    ...(controller ? { signal: controller.signal } : {}),
  });

  return {
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    exitCode: result.exitCode ?? 0,
  };
}
```

## Virtual Filesystem Bridge

ShadowClaw uses a custom `ShadowClawFileSystem` (`src/shell/fs.ts`) that extends `just-bash`'s `InMemoryFs`. This bridge ensures modifications to the virtual filesystem are synchronized back to persistent OPFS storage.

- **Read strategy:** On initialization, `createFileSystem` traverses the workspace and prepares file handles. Files are loaded into memory lazily when first accessed (via `DefenseInDepthBox.runTrustedAsync` in Node runtimes).
- **Write strategy:** Mutating methods like `writeFile`, `appendFile`, `mkdir`, `createExclusive` (`mktemp`), `link` (`ln`), `rm`, `cp`, and `mv` (for both files and directories) are hooked and executed within a trusted host storage context. Whenever a file or directory is created, moved, or removed under `/home/user`, the bridge flushes the change to the storage backend.

### Directory persistence (`mkdir`)

`ShadowClawFileSystem.mkdir()` mirrors `just-bash` directory creation into workspace storage when the target path resolves under `/home/user`. This keeps JS-shell-created folders visible in the Files page without requiring a separate sync step.

## Supported Commands

`just-bash` implements over 100 Unix-style commands, including:

- **File operations:** `cat`, `cp`, `ls`, `mkdir`, `mv`, `rm`, `rmdir`, `touch`, `tree`, `basename`, `dirname`, `stat`, `chmod`, `du`, `pwd`
- **Text processing:** `awk`, `column`, `comm`, `cut`, `diff`, `expand`, `fold`, `grep` (inc. `egrep`, `fgrep`), `head`, `join`, `md5sum`, `nl`, `od`, `paste`, `printf`, `rev`, `rg` (ripgrep), `sed`, `sort`, `strings`, `tac`, `tail`, `tr`, `uniq`, `wc`, `xargs`
- **Data & runtime:** `jq` (JSON), `sqlite3`, `yq` (YAML/XML), `js-exec` (JavaScript runtime)

## Key Capabilities

### Pipes and redirection

Supports standard POSIX piping (`|`) and redirection (`>`, `>>`, `2>&1`).

### Environment variables

Supports variable expansion (`$VAR`, `${VAR}`) and environment management via `export` and `env`.

### Recursive search

`rg` (ripgrep) is available for high-performance recursive text searching within the workspace.

### Operators

`|` `>` `>>` `&&` `||` `;` `\n` `$()` `` ` ` `` `$VAR` `"interpolation"` `# comments`

Real AST POSIX parsing with loops (`for`, `while`), string manipulations, and conditional statements.

## What Does NOT Work

| Feature             | Alternative                                      |
| ------------------- | ------------------------------------------------ |
| `curl`, `wget`      | `fetch_url` tool                                 |
| `apt`, `npm`, `pip` | No package management                            |
| `git` commands      | `git_*` tools                                    |
| `find -exec`        | Use `find ... \| xargs` or the `javascript` tool |
| Background jobs `&` | Not implemented                                  |
| Direct host access  | Strictly sandboxed to the virtual FS             |

## Timeout

Commands are constrained by `timeoutSec` (default 30 seconds). For long-running operations via WebVM (Unkernel default or v86 compatibility), the `VM_BASH_TIMEOUT_SEC` config key controls the timeout (default 900s / 15 minutes). When WebVM is disabled (`VM_BOOT_MODE = "disabled"`), unsupported (e.g., missing WebAssembly JSPI for Unkernel), or fails to boot, `bash` falls back transparently to `just-bash`. See [WebVM](vm.md) for backend details.

## Network Access Control

Network connectivity for the POSIX shell environment is managed dynamically:

- **Toggle State:** Controlled via the shared **Allow full internet access** option in **Settings → Networking** (`VM_BASH_FULL_INTERNET_ACCESS`, shared with WebVM Unkernel/v86 and the `bash`/`javascript` tools).
- **Enabled:** `just-bash` network property has `dangerouslyAllowFullInternetAccess: true` and `denyPrivateRanges: false`.
- **Disabled:** Public ranges are blocked (`denyPrivateRanges: true`), preventing outgoing internet access while retaining local sandboxed operations.

## Adding a Shell Command

See the [Adding a Shell Command](../guides/adding-a-shell-command.md) guide.
