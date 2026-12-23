import {
  computeWebVMRecipeHash,
  hasCustomApkRepositories,
  isKioskModeBypassedByUrl,
  isValidApkRepositoryEntry,
  normalizeSiteConfigWebVM,
  normalizeWebVMRecipe,
  resolveEffectiveX11KeyboardConfig,
  resolveWebVMRecipesDistro,
  resolveWebVMRecipesMinMemoryMiB,
  validateWebVMRecipe,
} from "./webvm-config.js";

describe("webvm-config", () => {
  describe("normalizeSiteConfigWebVM", () => {
    it("returns null when no webvm or legacy internetAccess config is declared", () => {
      expect(normalizeSiteConfigWebVM(null)).toBeNull();
      expect(normalizeSiteConfigWebVM({})).toBeNull();
      expect(normalizeSiteConfigWebVM({ site: { title: "Demo" } })).toBeNull();
    });

    it("supports legacy settings.internetAccess backward compatibility", () => {
      const normalized = normalizeSiteConfigWebVM({
        settings: { internetAccess: true },
      });
      expect(normalized).not.toBeNull();
      expect(normalized?.mode).toBe("standard");
      expect(normalized?.policy).toBe("default");
      expect(normalized?.network.runtime.internetAccess).toBe(true);
      expect(normalized?.network.legacyDeclaredInternetAccess).toBe(true);
    });

    it("normalizes kiosk mode defaults with two-phase network and enforced policy", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          recipes: [
            {
              id: "xeyes-demo",
              name: "Xeyes",
              packages: { apk: ["xeyes"] },
              entrypoint: "xeyes",
            },
          ],
        },
      });

      expect(normalized).not.toBeNull();
      expect(normalized?.enabled).toBe(true);
      expect(normalized?.mode).toBe("kiosk");
      expect(normalized?.policy).toBe("enforce");
      expect(normalized?.runtime.engine).toBe("unkernel");
      expect(normalized?.runtime.bootMode).toBe("eager");
      expect(normalized?.storage.dataDiskMode).toBe("persistent");
      expect(normalized?.network.provision.internetAccess).toBe(true);
      expect(normalized?.network.provision.netMode).toBe("packages");
      expect(normalized?.network.runtime.internetAccess).toBe(false);
      expect(normalized?.network.runtime.netMode).toBe("off");
      expect(normalized?.display.x11).toBe(true);
      expect(normalized?.display.x11Transport).toBe("tcp");
      expect(normalized?.kiosk.surface).toBe("x11");
      expect(normalized?.kiosk.chrome).toBe("window");
      expect(normalized?.kiosk.readyWhen).toBe("x11-window");
      expect(normalized?.kiosk.allowExit).toBe(true);
      expect(normalized?.kiosk.exposeWebMcp).toBe(true);
      expect(normalized?.recipes).toHaveLength(1);
      expect(normalized?.recipes[0]?.check).toBe(
        "command -v xeyes >/dev/null 2>&1",
      );
    });

    it("normalizes an optional Alpine mirror for provisioning only", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          network: {
            provision: {
              alpineCacheMirror: " https://xt-ml.github.io/xeyes-assets/ ",
            },
          },
        },
      });

      expect(normalized?.network.provision.alpineCacheMirror).toBe(
        "https://xt-ml.github.io/xeyes-assets/",
      );
      expect(normalized?.network.runtime).not.toHaveProperty(
        "alpineCacheMirror",
      );

      const legacy = normalizeSiteConfigWebVM({
        webvm: { enabled: true, mode: "kiosk" },
      });
      expect(legacy?.network.provision).not.toHaveProperty("alpineCacheMirror");
    });

    it("respects flat shorthand keys and explicit false runtime internetAccess", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          engine: "v86",
          x11: false,
          network: {
            internetAccess: false,
            netMode: "off",
          },
          kiosk: {
            surface: "terminal",
            chrome: "frameless",
            allowExit: false,
          },
        },
      });

      expect(normalized?.runtime.engine).toBe("v86");
      expect(normalized?.display.x11).toBe(false);
      expect(normalized?.network.runtime.internetAccess).toBe(false);
      expect(normalized?.network.runtime.netMode).toBe("off");
      expect(normalized?.kiosk.surface).toBe("terminal");
      expect(normalized?.kiosk.chrome).toBe("frameless");
      expect(normalized?.kiosk.readyWhen).toBe("terminal");
      expect(normalized?.kiosk.allowExit).toBe(false);
      expect(normalized?.kiosk.titlebar.mode).toBe("hidden");
      expect(normalized?.kiosk.titlebar.buttons.exit).toBe(false);
    });

    it("normalizes kiosk.titlebar shorthands, auto-hide clamping, array vs object buttons, and guardrails", () => {
      const boolHidden = normalizeSiteConfigWebVM({
        webvm: { enabled: true, mode: "kiosk", kiosk: { titlebar: false } },
      });
      expect(boolHidden?.kiosk.chrome).toBe("frameless");
      expect(boolHidden?.kiosk.titlebar.mode).toBe("hidden");
      expect(boolHidden?.kiosk.titlebar.buttons.exit).toBe(true);
      expect(boolHidden?.kiosk.titlebar.buttons.fullscreen).toBe(true);

      const strAutoHide = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: { titlebar: "auto-hide" },
        },
      });
      expect(strAutoHide?.kiosk.chrome).toBe("window");
      expect(strAutoHide?.kiosk.titlebar).toEqual({
        mode: "auto-hide",
        autoHide: true,
        autoHideDelayMs: 3000,
        revealOn: "edge",
        revealOnEdge: true,
        buttons: {
          audio: false,
          minimize: false,
          maximize: false,
          fullscreen: true,
          close: false,
          exit: false,
        },
      });

      const emptyArray = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: {
              mode: "hidden",
              buttons: [],
            },
          },
        },
      });
      expect(emptyArray?.kiosk.titlebar.buttons).toEqual({
        audio: false,
        minimize: false,
        maximize: false,
        fullscreen: false,
        close: false,
        exit: false,
      });

      const customObj = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            allowExit: false,
            titlebar: {
              mode: "auto-hide",
              autoHideDelayMs: 50,
              revealOnEdge: false,
              title: "My Xeyes App",
              buttons: {
                audio: true,
                fullscreen: true,
                close: true,
                exit: true,
              },
            },
          },
        },
      });
      expect(customObj?.kiosk.titlebar).toEqual({
        mode: "auto-hide",
        autoHide: true,
        autoHideDelayMs: 250,
        revealOn: "click",
        revealOnEdge: false,
        title: "My Xeyes App",
        buttons: {
          audio: true,
          minimize: false,
          maximize: false,
          fullscreen: true,
          close: true,
          exit: false,
        },
      });

      const framelessAutoHide = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: {
              mode: "hidden",
              autoHide: true,
              autoHideDelayMs: 3000,
              revealOn: "click",
              buttons: ["maximize", "fullscreen"],
            },
          },
        },
      });
      expect(framelessAutoHide?.kiosk.chrome).toBe("frameless");
      expect(framelessAutoHide?.kiosk.titlebar).toEqual({
        mode: "hidden",
        autoHide: true,
        autoHideDelayMs: 3000,
        revealOn: "click",
        revealOnEdge: false,
        buttons: {
          audio: false,
          minimize: false,
          maximize: true,
          fullscreen: true,
          close: false,
          exit: false,
        },
      });

      const handleNotch = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: {
              mode: "hidden",
              handle: "floating",
              handleEdge: "bottom",
              buttons: ["keyboard", "fullscreen", "exit"],
            },
          },
        },
      });
      expect(handleNotch?.kiosk.titlebar.handle).toBe("floating");
      expect(handleNotch?.kiosk.titlebar.handleEdge).toBe("bottom");

      const invalidHandle = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: {
              mode: "hidden",
              handle: "bogus" as any,
              handleEdge: "middle" as any,
            },
          },
        },
      });
      expect(invalidHandle?.kiosk.titlebar.handle).toBeUndefined();
      expect(invalidHandle?.kiosk.titlebar.handleEdge).toBeUndefined();
    });
  });

  describe("normalizeWebVMRecipe & validateWebVMRecipe", () => {
    it("normalizes array packages, string entrypoint, and legacy boot commands", () => {
      const recipe = normalizeWebVMRecipe({
        name: "My App",
        packages: ["curl", "jq"],
        boot: ["echo booting", "myapp &"],
        files: [
          {
            src: "./scripts/setup.sh",
            dest: "/usr/local/bin/setup.sh",
            mode: "755",
          },
        ],
      });

      expect(recipe.id).toBe("my-app");
      expect(recipe.packages.apk).toEqual(["curl", "jq"]);
      expect(recipe.setup).toEqual(["echo booting"]);
      expect(recipe.entrypoint).toEqual(["myapp"]);
      expect(recipe.check).toBe("command -v myapp >/dev/null 2>&1");
      expect(recipe.files[0]?.mode).toBe("0755");
    });

    it("rejects path traversal in file src and non-absolute dest", () => {
      const result = validateWebVMRecipe({
        schemaVersion: "1.0",
        id: "bad-recipe",
        name: "Bad",
        files: [
          {
            src: "../../etc/passwd",
            dest: "relative/path.txt",
            mode: "999",
          },
        ],
      });

      expect(result.valid).toBe(false);
      expect(result.errors.join("\n")).toMatch(/traversal|src/i);
      expect(result.errors.join("\n")).toMatch(/dest/i);
      expect(result.errors.join("\n")).toMatch(/mode/i);
    });

    it("accepts a valid portable recipe", () => {
      const result = validateWebVMRecipe({
        schemaVersion: "1.0",
        id: "xeyes-demo",
        version: "1.0.0",
        name: "Xeyes Kiosk",
        target: { os: "linux", distro: "alpine", arch: ["aarch64", "x86_64"] },
        requires: {
          display: "x11",
          audio: false,
          network: { provision: "packages", runtime: "none" },
        },
        repositories: ["main", "community"],
        packages: { apk: ["xeyes"] },
        entrypoint: ["xeyes"],
        check: "command -v xeyes >/dev/null 2>&1",
      });

      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it("validates version-pinned, tagged, shorthand, and personal APK repository entries", () => {
      expect(isValidApkRepositoryEntry("main")).toBe(true);
      expect(isValidApkRepositoryEntry("community")).toBe(true);
      expect(isValidApkRepositoryEntry("testing")).toBe(true);
      expect(isValidApkRepositoryEntry("@testing")).toBe(true);
      expect(
        isValidApkRepositoryEntry(
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
        ),
      ).toBe(true);
      expect(
        isValidApkRepositoryEntry(
          "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
        ),
      ).toBe(true);
      expect(
        isValidApkRepositoryEntry(
          "@personal https://apk.example.com/alpine/personal",
        ),
      ).toBe(true);
      expect(isValidApkRepositoryEntry("/opt/apk/local")).toBe(true);

      expect(isValidApkRepositoryEntry("")).toBe(false);
      expect(isValidApkRepositoryEntry("https://bad\nline")).toBe(false);
      expect(isValidApkRepositoryEntry("@bad /opt/../etc/apk")).toBe(false);
      expect(isValidApkRepositoryEntry("ftp://unsupported.example/repo")).toBe(
        false,
      );

      expect(hasCustomApkRepositories(["main", "community"])).toBe(false);
      expect(hasCustomApkRepositories(["main", "@testing"])).toBe(true);
      expect(
        hasCustomApkRepositories([
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
        ]),
      ).toBe(true);

      const validCustom = validateWebVMRecipe({
        schemaVersion: "1.0",
        id: "custom-repos",
        name: "Custom Repos",
        repositories: [
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
          "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
          "@personal https://apk.example.com/alpine/personal",
        ],
        packages: { apk: ["curl", "foo@testing", "bar@personal"] },
      });
      expect(validCustom.valid).toBe(true);

      const badRepos = validateWebVMRecipe({
        schemaVersion: "1.0",
        id: "bad-repos",
        name: "Bad Repos",
        repositories: ["https://ok.example/main\nrm -rf /"],
      });
      expect(badRepos.valid).toBe(false);
      expect(badRepos.errors[0]).toMatch(/repositories\[0\]/);
    });
  });

  describe("computeWebVMRecipeHash", () => {
    it("produces deterministic sha256 digests invariant to object key order", async () => {
      const a = normalizeWebVMRecipe({
        id: "xeyes",
        name: "Xeyes",
        packages: { apk: ["xeyes"] },
        env: { B: "2", A: "1" },
        entrypoint: ["xeyes"],
      });
      const b = normalizeWebVMRecipe({
        entrypoint: ["xeyes"],
        env: { A: "1", B: "2" },
        packages: { apk: ["xeyes"] },
        name: "Xeyes",
        id: "xeyes",
      });

      const hashA = await computeWebVMRecipeHash([a]);
      const hashB = await computeWebVMRecipeHash([b]);

      expect(hashA).toMatch(/^[a-f0-9]{64}$/);
      expect(hashA).toBe(hashB);

      const c = normalizeWebVMRecipe({
        id: "xeyes",
        name: "Xeyes",
        packages: { apk: ["xeyes", "xterm"] },
        entrypoint: ["xeyes"],
      });
      const hashC = await computeWebVMRecipeHash([c]);
      expect(hashC).not.toBe(hashA);
    });
  });

  describe("isKioskModeBypassedByUrl", () => {
    it("honors ?kiosk=0 or ?kiosk=false only when allowExit is true", () => {
      expect(isKioskModeBypassedByUrl("?kiosk=0", true)).toBe(true);
      expect(isKioskModeBypassedByUrl("?foo=1&kiosk=false", true)).toBe(true);
      expect(isKioskModeBypassedByUrl("?kiosk=1", true)).toBe(false);
      expect(isKioskModeBypassedByUrl("?kiosk=0", false)).toBe(false);
      expect(isKioskModeBypassedByUrl("", true)).toBe(false);
    });
  });

  describe("display.dragAndDrop and display.keyboard", () => {
    it("provides backwards-compatible defaults across kiosk, standard, and legacy configs", () => {
      const kiosk = normalizeSiteConfigWebVM({
        webvm: { enabled: true, mode: "kiosk" },
      });
      expect(kiosk?.display.dragAndDrop).toEqual({
        enabled: true,
        mode: "xdnd",
        stagingDir: "/home/user/drops",
        persistToWorkspace: false,
        maxFileBytes: 100 * 1024 * 1024,
        maxTotalBytes: 256 * 1024 * 1024,
        maxFilesPerDrop: 50,
        allowTextDrop: true,
        showImportButton: "auto",
      });
      expect(kiosk?.display.keyboard).toEqual({
        virtualKeyboard: "auto",
        showToolbar: "auto",
        showToggleButton: "auto",
        unicodeKeymap: true,
        captureShortcuts: true,
        layout: "en",
      });

      const standard = normalizeSiteConfigWebVM({
        webvm: { enabled: true, mode: "standard" },
      });
      expect(standard?.display.dragAndDrop.persistToWorkspace).toBe(true);

      const legacy = normalizeSiteConfigWebVM({
        settings: { internetAccess: true },
      });
      expect(legacy?.display.dragAndDrop.persistToWorkspace).toBe(true);
      expect(legacy?.display.keyboard.virtualKeyboard).toBe("auto");
    });

    it("sanitizes stagingDir, clamps bounds, and supports keyboard/import titlebar buttons", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          display: {
            dragAndDrop: {
              mode: "stage-only",
              stagingDir: "/home/user/../etc/passwd",
              persistToWorkspace: true,
              maxFileBytes: 128,
              maxTotalBytes: 1024 * 1024 * 1024 * 2,
              maxFilesPerDrop: 500,
              allowTextDrop: false,
              showImportButton: "always",
            },
            keyboard: {
              virtualKeyboard: "builtin",
              showToolbar: "always",
              showToggleButton: "never",
              unicodeKeymap: false,
              captureShortcuts: false,
              layout: "en-GB",
            },
          },
          kiosk: {
            titlebar: {
              mode: "hidden",
              buttons: ["maximize", "fullscreen", "keyboard", "import", "exit"],
            },
          },
        },
      });

      expect(normalized?.display.dragAndDrop).toEqual({
        enabled: true,
        mode: "stage-only",
        stagingDir: "/home/user/drops",
        persistToWorkspace: true,
        maxFileBytes: 1024,
        maxTotalBytes: 1024 * 1024 * 1024,
        maxFilesPerDrop: 200,
        allowTextDrop: false,
        showImportButton: "always",
      });
      expect(normalized?.display.keyboard).toEqual({
        virtualKeyboard: "builtin",
        showToolbar: "always",
        showToggleButton: "never",
        unicodeKeymap: false,
        captureShortcuts: false,
        layout: "en-GB",
      });
      expect(normalized?.kiosk.titlebar.buttons).toEqual({
        audio: false,
        minimize: false,
        maximize: true,
        fullscreen: true,
        close: false,
        exit: true,
        keyboard: true,
        import: true,
      });

      const disabledDnd = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          display: {
            dragAndDrop: { enabled: false, stagingDir: "relative/dir" },
          },
        },
      });
      expect(disabledDnd?.display.dragAndDrop.enabled).toBe(false);
      expect(disabledDnd?.display.dragAndDrop.mode).toBe("off");
      expect(disabledDnd?.display.dragAndDrop.stagingDir).toBe(
        "/home/user/drops",
      );
    });

    it("resolveEffectiveX11KeyboardConfig merges runtime overrides over site defaults without overwriting unset fields", () => {
      const siteKbd = {
        virtualKeyboard: "auto" as const,
        showToggleButton: "auto" as const,
        showToolbar: "auto" as const,
        unicodeKeymap: false,
        captureShortcuts: false,
        layout: "en-NZ",
      };

      expect(
        resolveEffectiveX11KeyboardConfig(siteKbd, {
          virtualKeyboard: "",
          showToggleButton: null,
          showToolbar: "bogus",
          layout: "  ",
        }),
      ).toEqual(siteKbd);

      expect(
        resolveEffectiveX11KeyboardConfig(siteKbd, {
          virtualKeyboard: "builtin",
          showToggleButton: "always",
          showToolbar: "never",
          layout: "en-GB",
        }),
      ).toEqual({
        virtualKeyboard: "builtin",
        showToggleButton: "always",
        showToolbar: "never",
        unicodeKeymap: false,
        captureShortcuts: false,
        layout: "en-GB",
      });

      expect(
        resolveEffectiveX11KeyboardConfig(null, { showToggleButton: "always" }),
      ).toEqual({
        virtualKeyboard: "auto",
        showToggleButton: "always",
        showToolbar: "auto",
        unicodeKeymap: true,
        captureShortcuts: true,
        layout: "en",
      });
    });

    it("resolveWebVMRecipesDistro returns explicit recipe distro, defaults to alpine, and rejects conflicts", () => {
      expect(resolveWebVMRecipesDistro([])).toBe("alpine");
      expect(
        resolveWebVMRecipesDistro([
          normalizeWebVMRecipe({ name: "Defaulted", entrypoint: "sh" }),
        ]),
      ).toBe("alpine");
      expect(
        resolveWebVMRecipesDistro([
          normalizeWebVMRecipe({
            name: "Deb",
            target: { distro: "debian" },
            entrypoint: "bash",
          }),
        ]),
      ).toBe("debian");
      expect(() =>
        resolveWebVMRecipesDistro([
          normalizeWebVMRecipe({
            name: "Alp",
            target: { distro: "alpine" },
            entrypoint: "sh",
          }),
          normalizeWebVMRecipe({
            name: "Deb",
            target: { distro: "debian" },
            entrypoint: "bash",
          }),
        ]),
      ).toThrow(/Conflicting recipe target distros/);
    });
  });
  describe("display.launcher and the apps titlebar button", () => {
    it("defaults launcher to allow-all with icons", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: { enabled: true },
      });
      expect(normalized?.display.launcher).toEqual({
        allowList: [],
        showIcons: true,
      });
      const legacy = normalizeSiteConfigWebVM({
        settings: { internetAccess: false },
      });
      expect(legacy?.display.launcher).toEqual({
        allowList: [],
        showIcons: true,
      });
    });

    it("normalizes allowList entries and showIcons", () => {
      const normalized = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          display: {
            launcher: {
              allowList: [" /usr/bin/ ", "freecell", "", 7, "freecell"],
              showIcons: false,
            },
          },
        },
      });
      expect(normalized?.display.launcher).toEqual({
        allowList: ["/usr/bin/", "freecell"],
        showIcons: false,
      });
    });

    it("supports the apps titlebar button in array and object form", () => {
      const arrayForm = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: { mode: "hidden", buttons: ["apps", "exit"] },
          },
        },
      });
      expect(arrayForm?.kiosk.titlebar.buttons.apps).toBe(true);

      const objectForm = normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            titlebar: { mode: "hidden", buttons: { apps: true, exit: true } },
          },
        },
      });
      expect(objectForm?.kiosk.titlebar.buttons.apps).toBe(true);

      const absent = normalizeSiteConfigWebVM({
        webvm: { enabled: true, mode: "kiosk" },
      });
      expect(absent?.kiosk.titlebar.buttons.apps).toBeUndefined();
    });
  });

  describe("resolveWebVMRecipesMinMemoryMiB", () => {
    it("returns the maximum requires.minMemoryMiB across recipes or undefined", () => {
      const r1 = normalizeWebVMRecipe({ id: "a", name: "A" });
      const r2 = normalizeWebVMRecipe({
        id: "b",
        name: "B",
        requires: { minMemoryMiB: 512 },
      });
      const r3 = normalizeWebVMRecipe({
        id: "c",
        name: "C",
        requires: { minMemoryMiB: 1024 },
      });
      expect(resolveWebVMRecipesMinMemoryMiB([r1])).toBeUndefined();
      expect(resolveWebVMRecipesMinMemoryMiB([r1, r2, r3])).toBe(1024);
    });
  });
});
