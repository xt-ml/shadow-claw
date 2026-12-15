import { extractToolBrief } from "./extract-tool-brief.js";

describe("extractToolBrief", () => {
  it("does not truncate on abbreviations inside parentheses like terminal_send", () => {
    const desc =
      "Send raw text and/or named control/navigation keys (e.g. 'enter', 'esc', 'tab', 'ctrl+c', 'up') to the active interactive WebVM terminal PTY session, then read back recent output.";
    expect(extractToolBrief(desc)).toBe(
      "Send raw text and/or named control/navigation keys (e.g. 'enter', 'esc', 'tab', 'ctrl+c', 'up') to the active interactive WebVM terminal PTY session, then read back recent output",
    );
  });

  it("extracts only the first sentence on multi-sentence descriptions like terminal_read", () => {
    const desc =
      "Read recent output from the active interactive WebVM terminal PTY session (useful for TUI apps like vim, htop, or interactive REPLs). Returns active status and buffered lines without mutating state.";
    expect(extractToolBrief(desc)).toBe(
      "Read recent output from the active interactive WebVM terminal PTY session (useful for TUI apps like vim, htop, or interactive REPLs)",
    );
  });

  it("handles dotted identifiers inside parentheses like git_config", () => {
    const desc =
      "Get or set a git config value for a repo (e.g. user.name, user.email). When value is omitted, reads the current setting.";
    expect(extractToolBrief(desc)).toBe(
      "Get or set a git config value for a repo (e.g. user.name, user.email)",
    );
  });

  it("ignores unparenthesized abbreviations before splitting the first sentence", () => {
    const desc = "Use e.g. foo or i.e. bar. Next sentence.";
    expect(extractToolBrief(desc)).toBe("Use e.g. foo or i.e. bar");
  });

  it("strips a trailing period from a single sentence", () => {
    expect(extractToolBrief("Bash tool.")).toBe("Bash tool");
  });

  it("returns empty string for empty or whitespace input", () => {
    expect(extractToolBrief("")).toBe("");
    expect(extractToolBrief("   \n\t  ")).toBe("");
  });
});
