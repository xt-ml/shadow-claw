import {
  buildPeerInviteUrl,
  generateInviteSecret,
} from "../../../utils/peer-invite.js";
import {
  buildSharedFolderA2UICard,
  extractFolderJoinLinks,
  formatBytesCompact,
  parseFolderShareLinks,
  renderSharedFolderShareCard,
} from "./shared-folder-card.js";

describe("shared-folder-card utility", () => {
  it("extracts deduplicated ?join= URLs and strips trailing markdown punctuation", () => {
    const text = [
      "Join my specs folder: https://example.com/shadow-claw/?join=raw.abc123).",
      "Also inside markdown [Specs](https://example.com/shadow-claw/?join=raw.abc123)",
      "And second link: https://host.local:8443/app?foo=1&join=gz.xyz789!",
      "Unrelated: https://example.com/page?peer=abc",
    ].join("\n");

    expect(extractFolderJoinLinks(text)).toEqual([
      "https://example.com/shadow-claw/?join=raw.abc123",
      "https://host.local:8443/app?foo=1&join=gz.xyz789",
    ]);
  });

  it("parses only valid folder invite bundles and ignores peer/room/malformed links", async () => {
    const folderUrl = await buildPeerInviteUrl(
      "https://xt-ml.github.io/shadow-claw/",
      {
        v: 1,
        type: "folder",
        id: "fld-123",
        name: "Project Specs",
        host: "peer-alice",
        k: generateInviteSecret(),
      },
    );
    const peerUrl = await buildPeerInviteUrl(
      "https://xt-ml.github.io/shadow-claw/",
      {
        v: 1,
        type: "peer",
        id: "peer-bob",
      },
    );
    const badUrl =
      "https://xt-ml.github.io/shadow-claw/?join=raw.!!!invalid!!!";

    const parsed = await parseFolderShareLinks(
      `Folder: ${folderUrl}\nPeer: ${peerUrl}\nBroken: ${badUrl}`,
    );

    expect(parsed).toHaveLength(1);
    expect(parsed[0].url).toBe(folderUrl);
    expect(parsed[0].bundle.type).toBe("folder");
    expect(parsed[0].bundle.id).toBe("fld-123");
    expect(parsed[0].bundle.name).toBe("Project Specs");
    expect(parsed[0].bundle.host).toBe("peer-alice");
  });

  it("formats compact byte sizes", () => {
    expect(formatBytesCompact(undefined)).toBe("");
    expect(formatBytesCompact(0)).toBe("0 B");
    expect(formatBytesCompact(512)).toBe("512 B");
    expect(formatBytesCompact(2048)).toBe("2.0 KB");
    expect(formatBytesCompact(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("builds an A2UI v1.0 share card envelope with accessible metadata and actions", () => {
    const bundle = {
      v: 1 as const,
      type: "folder" as const,
      id: "fld-a2ui",
      name: "Shared Notes",
      host: "peer-alice",
    };
    const url = "https://xt-ml.github.io/shadow-claw/?join=raw.test";
    const envelope = buildSharedFolderA2UICard(bundle, url, {
      mode: "read-only",
      totalFiles: 12,
      totalBytes: 4096,
    }) as any;

    expect(envelope.version).toBe("1.0");
    expect(envelope.surfaceId).toBe("shared-folder-fld-a2ui");
    expect(Array.isArray(envelope.components)).toBe(true);
    const json = JSON.stringify(envelope);
    expect(json).toContain("Shared Notes");
    expect(json).toContain("Read-only");
    expect(json).toContain("12 files");
    expect(json).toContain("connect_shared_folder");
    expect(json).toContain("open_shared_folder");
  });

  it("renders a safe, accessible DOM card without innerHTML and wires actions", async () => {
    const onConnect = async () => {};
    let connectCalled = false;
    let openCalled = false;

    const card = renderSharedFolderShareCard(document, {
      bundle: {
        v: 1,
        type: "folder",
        id: "fld-dom",
        name: "<img src=x onerror=alert(1)> Specs",
        host: "peer-alice",
      },
      url: "https://xt-ml.github.io/shadow-claw/?join=raw.test",
      mode: "read-only",
      totalFiles: 3,
      totalBytes: 1536,
      onConnect: async () => {
        connectCalled = true;
        await onConnect();
      },
      onOpen: () => {
        openCalled = true;
      },
    });

    expect(card.getAttribute("role")).toBe("region");
    expect(card.getAttribute("aria-label")).toContain("Specs");
    expect(card.querySelector("img")).toBeNull();
    expect(card.textContent).toContain("<img src=x onerror=alert(1)> Specs");
    expect(card.textContent).toContain("Read-only");
    expect(card.textContent).toContain("3 files");
    expect(card.textContent).toContain("1.5 KB");

    const fallbackLink = card.querySelector(
      "a.shared-folder-card__link",
    ) as HTMLAnchorElement;
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink.getAttribute("rel")).toBe("noopener noreferrer");

    const connectBtn = card.querySelector(
      'button[data-action="connect"]',
    ) as HTMLButtonElement;
    const openBtn = card.querySelector(
      'button[data-action="open"]',
    ) as HTMLButtonElement;
    expect(connectBtn.textContent).toContain("Connect & Sync");
    expect(openBtn.textContent).toContain("Open in Files");

    connectBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(connectCalled).toBe(true);
    const status = card.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Connected");

    openBtn.click();
    expect(openCalled).toBe(true);
  });

  it("omits unsafe javascript: fallback link hrefs", () => {
    const card = renderSharedFolderShareCard(document, {
      bundle: {
        v: 1,
        type: "folder",
        id: "fld-unsafe",
        name: "Unsafe",
      },
      url: "javascript:alert(1)",
    });

    expect(card.querySelector("a.shared-folder-card__link")).toBeNull();
  });
});
