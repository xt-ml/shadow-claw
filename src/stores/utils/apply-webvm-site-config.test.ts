import { jest } from "@jest/globals";
import { CONFIG_KEYS } from "../../config/config.js";
import { applyWebVMSiteConfig } from "./apply-webvm-site-config.js";

function makeInMemoryDb(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getConfig: jest.fn(async (_db: any, key: string) => store.get(key) ?? null),
    setConfig: jest.fn(async (_db: any, key: string, value: string) => {
      store.set(key, value);
    }),
  };
}

describe("applyWebVMSiteConfig", () => {
  it("enforces kiosk settings bidirectionally including false runtime internetAccess", async () => {
    const { store, getConfig, setConfig } = makeInMemoryDb({
      [CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS]: "true",
      [CONFIG_KEYS.VM_BOOT_MODE]: "disabled",
      [CONFIG_KEYS.VM_UNKERNEL_NET_MODE]: "auto",
    });

    const postMessage = jest.fn();
    const orchestrator: any = {
      vmBashFullInternetAccess: true,
      vmBootMode: "disabled",
      vmEngine: "unkernel",
      agentWorker: { postMessage },
    };

    const normalized = await applyWebVMSiteConfig(
      {} as any,
      {
        webvm: {
          enabled: true,
          mode: "kiosk",
          policy: "enforce",
          runtime: {
            engine: "unkernel",
            bootMode: "eager",
            memoryMiB: 1024,
          },
          storage: {
            dataDiskMode: "persistent",
            dataDiskSizeGiB: 8,
            diskNamespace: "xeyes-kiosk",
          },
          network: {
            provision: { internetAccess: true, netMode: "packages" },
            runtime: { internetAccess: false, netMode: "off" },
          },
          display: { x11: true, x11Transport: "tcp", x11Backdrop: true },
          audio: { enabled: false },
          recipes: [
            {
              id: "xeyes",
              name: "Xeyes",
              packages: ["xeyes"],
              entrypoint: ["xeyes"],
            },
          ],
        },
      },
      orchestrator,
      { getConfig, setConfig },
    );

    expect(normalized?.mode).toBe("kiosk");
    expect(store.get(CONFIG_KEYS.VM_BOOT_MODE)).toBe("auto");
    expect(store.get(CONFIG_KEYS.VM_ENGINE)).toBe("unkernel");
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB)).toBe("1024");
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB)).toBe("8");
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE)).toBe(
      "xeyes-kiosk",
    );
    expect(store.get(CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS)).toBe("false");
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_NET_MODE)).toBe("off");
    expect(store.get(CONFIG_KEYS.VM_X11_ENABLED)).toBe("true");
    expect(store.get(CONFIG_KEYS.VM_X11_BACKDROP)).toBe("true");
    expect(store.get(CONFIG_KEYS.VM_SOUND_ENABLED)).toBe("false");
    expect(orchestrator.vmBashFullInternetAccess).toBe(false);
    expect(orchestrator.vmBootMode).toBe("auto");
    expect(postMessage).toHaveBeenCalledWith({
      type: "set-vm-mode",
      payload: expect.objectContaining({
        mode: "auto",
        allowFullInternetAccess: false,
        unkernelNetMode: "off",
        unkernelDiskNamespace: "xeyes-kiosk",
      }),
    });
  });

  it("preserves user overrides when policy is default", async () => {
    const { store, getConfig, setConfig } = makeInMemoryDb({
      [CONFIG_KEYS.VM_BOOT_MODE]: "disabled",
      [CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS]: "true",
      [CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB]: "2048",
    });

    await applyWebVMSiteConfig(
      {} as any,
      {
        webvm: {
          enabled: true,
          mode: "standard",
          policy: "default",
          runtime: { memoryMiB: 512 },
          network: { runtime: { internetAccess: false, netMode: "off" } },
        },
      },
      null,
      { getConfig, setConfig },
    );

    expect(store.get(CONFIG_KEYS.VM_BOOT_MODE)).toBe("disabled");
    expect(store.get(CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS)).toBe("true");
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB)).toBe("2048");
  });

  it("maps v86 eager bootMode to 9p", async () => {
    const { store, getConfig, setConfig } = makeInMemoryDb();
    await applyWebVMSiteConfig(
      {} as any,
      {
        webvm: {
          enabled: true,
          mode: "kiosk",
          runtime: { engine: "v86", bootMode: "eager" },
        },
      },
      null,
      { getConfig, setConfig },
    );
    expect(store.get(CONFIG_KEYS.VM_ENGINE)).toBe("v86");
    expect(store.get(CONFIG_KEYS.VM_BOOT_MODE)).toBe("9p");
  });
  it("always writes the site launcher allowList as a JSON array", async () => {
    const { store, getConfig, setConfig } = makeInMemoryDb({
      [CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST]: JSON.stringify(["stale"]),
    });

    await applyWebVMSiteConfig(
      {} as any,
      {
        webvm: {
          enabled: true,
          policy: "default",
          display: { launcher: { allowList: ["/usr/bin/", "freecell"] } },
        },
      },
      null,
      { getConfig, setConfig },
    );

    expect(
      JSON.parse(store.get(CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST) as string),
    ).toEqual(["/usr/bin/", "freecell"]);

    await applyWebVMSiteConfig({} as any, { webvm: { enabled: true } }, null, {
      getConfig,
      setConfig,
    });
    expect(
      JSON.parse(store.get(CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST) as string),
    ).toEqual([]);
  });

  it("keeps runtime memoryMiB as auto when omitted even if recipes declare requires.minMemoryMiB", async () => {
    const { store, getConfig, setConfig } = makeInMemoryDb();
    await applyWebVMSiteConfig(
      {} as any,
      {
        webvm: {
          enabled: true,
          mode: "kiosk",
          policy: "default",
          recipes: [
            {
              id: "heavy",
              name: "Heavy",
              requires: { minMemoryMiB: 1024 },
              entrypoint: ["xeyes"],
            },
          ],
        },
      },
      null,
      { getConfig, setConfig },
    );
    expect(store.get(CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB)).toBe("auto");
  });
});
