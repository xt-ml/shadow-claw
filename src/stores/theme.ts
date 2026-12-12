import { Signal } from "signal-polyfill";
import {
  getNamespacedItem,
  getNamespacedStorageKey,
  setNamespacedItem,
} from "../utils/namespaced-storage.js";

export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const Themes = {
  Light: "light" as const,
  Dark: "dark" as const,
  System: "system" as const,
};

const THEME_KEY = "shadow-claw-theme";
const SHADOW_CLAW_THEME_PROPERTIES = [
  "--shadow-claw-accent-color",
  "--shadow-claw-accent-hover",
  "--shadow-claw-accent-primary",
  "--shadow-claw-accent-secondary",
  "--shadow-claw-bg-primary",
  "--shadow-claw-bg-primary-reverse",
  "--shadow-claw-bg-secondary",
  "--shadow-claw-bg-tertiary",
  "--shadow-claw-border-color",
  "--shadow-claw-error-color",
  "--shadow-claw-hljs-background-color",
  "--shadow-claw-important-color",
  "--shadow-claw-link",
  "--shadow-claw-link-hover",
  "--shadow-claw-on-error",
  "--shadow-claw-on-primary",
  "--shadow-claw-success-color",
  "--shadow-claw-surface-tint",
  "--shadow-claw-text-primary",
  "--shadow-claw-text-secondary",
  "--shadow-claw-text-tertiary",
  "--shadow-claw-warning",
  "--shadow-claw-warning-color",
  "--shadow-claw-shadow-sm",
  "--shadow-claw-shadow-md",
  "--shadow-claw-shadow-lg",
] as const;

/**
 * Get the system theme preference
 */
function getSystemTheme(): ResolvedTheme {
  if (typeof window.matchMedia !== "function") {
    return "light";
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/**
 * Resolve theme choice to actual theme
 */
function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  return choice === "system" ? getSystemTheme() : choice;
}

function syncShadowClawThemeProperties(
  root: HTMLElement,
  shadowAgent: HTMLElement,
): void {
  if (typeof getComputedStyle !== "function") {
    return;
  }

  const computed = getComputedStyle(root);
  const propertyNames = new Set<string>();

  for (let index = 0; index < computed.length; index += 1) {
    const name = computed.item(index);
    if (name.startsWith("--shadow-claw-")) {
      propertyNames.add(name);
    }
  }

  for (let index = 0; index < root.style.length; index += 1) {
    const name = root.style.item(index);
    if (name.startsWith("--shadow-claw-")) {
      propertyNames.add(name);
    }
  }

  SHADOW_CLAW_THEME_PROPERTIES.forEach((name) => propertyNames.add(name));

  for (const name of propertyNames) {
    const value =
      computed.getPropertyValue(name).trim() ||
      root.style.getPropertyValue(name).trim();
    if (value) {
      shadowAgent.style.setProperty(name, value);
    }
  }
}

/**
 * Apply theme to DOM
 */
function applyTheme(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  if (resolved === "dark") {
    root.classList.add("dark-mode");
    root.classList.remove("light-mode");
  } else {
    root.classList.add("light-mode");
    root.classList.remove("dark-mode");
  }

  // Apply to ShadowClaw hosts directly so class-scoped defaults cannot mask
  // custom properties inherited from the document root.
  for (const shadowAgent of document.querySelectorAll("shadow-claw")) {
    if (!(shadowAgent instanceof HTMLElement)) {
      continue;
    }

    if (resolved === "dark") {
      shadowAgent.classList.add("dark-mode");
      shadowAgent.classList.remove("light-mode");
    } else {
      shadowAgent.classList.add("light-mode");
      shadowAgent.classList.remove("dark-mode");
    }

    syncShadowClawThemeProperties(root, shadowAgent);
  }

  // Apply to body element directly if present
  if (typeof document !== "undefined" && document.body) {
    if (resolved === "dark") {
      document.body.classList.add("dark-mode");
      document.body.classList.remove("light-mode");
    } else {
      document.body.classList.add("light-mode");
      document.body.classList.remove("dark-mode");
    }
  }

  // Dispatch event for other components to respond if needed
  window.dispatchEvent(
    new CustomEvent("shadow-claw-theme-change", {
      detail: { theme: resolved },
    }),
  );
}

const stored = (getNamespacedItem(THEME_KEY) as ThemeChoice) || "system";

const initialResolved = resolveTheme(stored);
applyTheme(initialResolved);

export class ThemeStore {
  private _resolved: Signal.State<ResolvedTheme>;
  private _theme: Signal.State<ThemeChoice>;

  constructor() {
    this._theme = new Signal.State(stored);
    this._resolved = new Signal.State(initialResolved);
  }

  /**
   * Get current theme info
   */
  getTheme(): { theme: ThemeChoice; resolved: ResolvedTheme } {
    return { theme: this.theme, resolved: this.resolved };
  }

  /**
   * Initialize listeners - should be called once
   */
  init(): void {
    // Listen for system theme changes — always override current choice
    if (typeof window.matchMedia === "function") {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      mql.addEventListener("change", () => {
        const resolved = getSystemTheme();
        setNamespacedItem(THEME_KEY, "system");
        applyTheme(resolved);
        this._theme.set("system");
        this._resolved.set(resolved);
      });
    }

    // Listen for storage changes (tab sync)
    window.addEventListener("storage", (e) => {
      const targetKey = getNamespacedStorageKey(THEME_KEY);
      if (e.key === targetKey && e.newValue) {
        this.setTheme(e.newValue as ThemeChoice);
      }
    });
  }

  get resolved(): ResolvedTheme {
    return this._resolved.get();
  }

  /**
   * Set the theme
   */
  setTheme(theme: ThemeChoice): void {
    const resolved = resolveTheme(theme);
    setNamespacedItem(THEME_KEY, theme);
    applyTheme(resolved);
    this._theme.set(theme);
    this._resolved.set(resolved);
  }

  get theme(): ThemeChoice {
    return this._theme.get();
  }
}

export const themeStore = new ThemeStore();
themeStore.init();
