import {
  createFrontmatterDetailsElement,
  createFrontmatterElement,
  dedentLeadingWhitespace,
  PostFrontmatter,
  renderFrontmatterMarkup,
  splitFrontmatter,
} from "./frontmatter.js";

describe("frontmatter utilities", () => {
  it("parses YAML frontmatter content without external dependencies", () => {
    const markdown = [
      "---",
      'title: "On Developing Loops"',
      'slug: "on-developing-loops"',
      "---",
      "# Heading",
    ].join("\n");

    const parsed = splitFrontmatter(markdown);

    expect(parsed.data).toEqual({
      title: "On Developing Loops",
      slug: "on-developing-loops",
    });
    expect(parsed.content.trim()).toBe("# Heading");
  });

  it("parses booleans, nulls, numbers, comments, quotes, lists, nested maps, and block scalars", () => {
    const markdown = [
      "---",
      "# Top comment",
      'title: "Quoted \\"Title\\"" # inline comment',
      "subtitle: 'It''s fine'",
      "published: true",
      "draft: false",
      "count: 42",
      "ratio: 3.14",
      "nothing: null",
      "tilde: ~",
      'tags: [alpha, "beta, two", 3]',
      "inlineMeta: {author: Karl, active: true}",
      "items:",
      "  - first",
      '  - "second"',
      "  - name: third",
      "    order: 1",
      "sameIndentList:",
      "- one",
      "- two",
      "nested:",
      "  a: hello",
      "  b: false",
      "summary: >-",
      "  Line one",
      "  line two",
      "notes: |",
      "  First line",
      "  Second line",
      "---",
      "Body text",
    ].join("\n");

    const parsed = splitFrontmatter(markdown);
    expect(parsed.data).toEqual({
      title: 'Quoted "Title"',
      subtitle: "It's fine",
      published: true,
      draft: false,
      count: 42,
      ratio: 3.14,
      nothing: null,
      tilde: null,
      tags: ["alpha", "beta, two", 3],
      inlineMeta: { author: "Karl", active: true },
      items: ["first", "second", { name: "third", order: 1 }],
      sameIndentList: ["one", "two"],
      nested: { a: "hello", b: false },
      summary: "Line one line two",
      notes: "First line\nSecond line\n",
    });
    expect(parsed.content).toBe("Body text");
  });

  it("handles CRLF delimiters, trailing spaces, empty frontmatter, and EOF closing", () => {
    const crlf = "---  \r\ntitle: CRLF Post\r\n---  \r\nContent";
    expect(splitFrontmatter(crlf)).toEqual({
      data: { title: "CRLF Post" },
      content: "Content",
    });

    const eofClose = "---\ntitle: EOF Only\n---";
    expect(splitFrontmatter(eofClose)).toEqual({
      data: { title: "EOF Only" },
      content: "",
    });

    const emptyBlock = "---\n---\nAfter";
    expect(splitFrontmatter(emptyBlock)).toEqual({
      data: {},
      content: "After",
    });
  });

  it("handles escapes, quoted keys, nested flow collections, all block chomps, URL hashes, and edge scalars", () => {
    const markdown = [
      "---",
      'escaped: "line1\\nline2\\t\\\\\\/\\b\\f\\r\\u0041"',
      "single: 'don''t stop'",
      '"foo:bar": 1',
      "'a-b': true",
      "emptyArr: []",
      "emptyObj: {}",
      'nestedFlow: {a: [1, 2], b: {c: "x,y"}}',
      "neg: -42",
      "sci: 1.5e2",
      "isoDate: 2026-12-05T18:49:00Z",
      "urlWithHash: https://example.com/a#section # real comment",
      "litStrip: |-",
      "  alpha",
      "  beta",
      "",
      "litKeep: |+",
      "  one",
      "",
      "foldClip: >",
      "  first",
      "  second",
      "",
      "  para2",
      "foldKeep: >+",
      "  end",
      "",
      "seqWithBlock:",
      "  - |-",
      "    inside",
      "    list",
      "  -",
      "    key: val",
      "...",
      "After dots",
    ].join("\n");

    const parsed = splitFrontmatter(markdown);
    expect(parsed.data).toEqual({
      escaped: "line1\nline2\t\\/\b\f\rA",
      single: "don't stop",
      "foo:bar": 1,
      "a-b": true,
      emptyArr: [],
      emptyObj: {},
      nestedFlow: { a: [1, 2], b: { c: "x,y" } },
      neg: -42,
      sci: 150,
      isoDate: "2026-12-05T18:49:00Z",
      urlWithHash: "https://example.com/a#section",
      litStrip: "alpha\nbeta",
      litKeep: "one\n\n",
      foldClip: "first second\npara2\n",
      foldKeep: "end\n\n",
      seqWithBlock: ["inside\nlist", { key: "val" }],
    });
    expect(parsed.content).toBe("After dots");

    const unclosed = "---\ntitle: Unclosed\nNo closing marker";
    expect(splitFrontmatter(unclosed)).toEqual({
      data: {},
      content: unclosed,
    });
  });

  it("handles markdown with no frontmatter or empty input in splitFrontmatter", () => {
    const emptyParsed = splitFrontmatter("");
    expect(emptyParsed.data).toEqual({});
    expect(emptyParsed.content).toBe("");

    const plainParsed = splitFrontmatter("Just plain markdown");
    expect(plainParsed.data).toEqual({});
    expect(plainParsed.content).toBe("Just plain markdown");
  });

  it("parses indented frontmatter when text is embedded inside formatted HTML script tags", () => {
    const indentedHtml = `
      ---
      title: "Article"
      created: "1970-01-01T00:00:00Z"
      updated: "1970-01-01T00:00:00Z"
      slug: "article"
      ---

      <article>
        <h2>Big Buck Bunny</h2>
      </article>
    `;

    const parsed = splitFrontmatter(indentedHtml);
    expect(parsed.data).toEqual({
      title: "Article",
      created: "1970-01-01T00:00:00Z",
      updated: "1970-01-01T00:00:00Z",
      slug: "article",
    });
    expect(parsed.content).toContain("<article>");
    expect(parsed.content).not.toContain('title: "Article"');
  });

  it("parses frontmatter with leading newline without indentation", () => {
    const unindentedWithLeadingNewline =
      '\n---\ntitle: "Article"\ncreated: "1970-01-01T00:00:00Z"\nslug: "article"\n---\n\n<article>\n  <h2>Big Buck Bunny</h2>\n</article>';

    const parsed = splitFrontmatter(unindentedWithLeadingNewline);
    expect(parsed.data).toEqual({
      title: "Article",
      created: "1970-01-01T00:00:00Z",
      slug: "article",
    });
    expect(parsed.content).toContain("<article>");
    expect(parsed.content).not.toContain('title: "Article"');
  });

  it("dedents leading whitespace correctly", () => {
    const indented = "\n    line 1\n    line 2\n      line 3\n  ";
    expect(dedentLeadingWhitespace(indented)).toBe(
      "line 1\nline 2\n  line 3\n",
    );
    expect(dedentLeadingWhitespace("")).toBe("");
    expect(dedentLeadingWhitespace("hello\nworld")).toBe("hello\nworld");
    expect(dedentLeadingWhitespace("\n---\ntitle: Article\n---")).toBe(
      "---\ntitle: Article\n---",
    );
    expect(dedentLeadingWhitespace("\r\n\r\n---\ntitle: Article\n---")).toBe(
      "---\ntitle: Article\n---",
    );
  });

  describe("createFrontmatterElement", () => {
    it("renders header with title and updated timestamp", () => {
      const element = createFrontmatterElement(
        {
          title: "My Article",
          updated: "2026-03-15T10:00:00Z",
          created: "2026-01-01T10:00:00Z",
        } as PostFrontmatter,
        document,
      );

      expect(element.tagName.toLowerCase()).toBe("header");
      expect(element.getAttribute("class")).toBe("markdown-frontmatter");

      const title = element.querySelector("h1");
      expect(title?.textContent).toBe("My Article");
      expect(title?.getAttribute("class")).toBe("markdown-frontmatter__title");

      const time = element.querySelector("time");
      expect(time?.getAttribute("datetime")).toBe("2026-03-15T10:00:00Z");
      expect(time?.textContent).toBeDefined();
    });

    it("falls back to created timestamp when updated is missing", () => {
      const element = createFrontmatterElement(
        {
          created: "2026-01-01T10:00:00Z",
        } as PostFrontmatter,
        document,
      );

      const title = element.querySelector("h1");
      expect(title).toBeNull();

      const time = element.querySelector("time");
      expect(time?.getAttribute("datetime")).toBe("2026-01-01T10:00:00Z");
    });

    it("renders empty header container when no title or timestamp is provided", () => {
      const element = createFrontmatterElement({} as PostFrontmatter, document);
      expect(element.children.length).toBe(0);
    });
  });

  it("builds frontmatter DOM element using createElement semantics", () => {
    const element = createFrontmatterDetailsElement(
      { title: "Post", slug: "post" } as PostFrontmatter,
      document,
    );

    expect(element.tagName.toLowerCase()).toBe("section");
    expect(element.getAttribute("class")).toBe("markdown-frontmatter");
    expect(element.getAttribute("data-frontmatter")).toContain(
      '"title": "Post"',
    );

    const summary = element.querySelector("summary");
    expect(summary?.textContent).toBe("Frontmatter");

    const code = element.querySelector("code");
    expect(code?.textContent).toContain('"slug": "post"');
  });

  it("throws in createFrontmatterDetailsElement if documentInstance is invalid", () => {
    expect(() =>
      createFrontmatterDetailsElement({} as PostFrontmatter, null as any),
    ).toThrow("A valid documentInstance is required");

    expect(() =>
      createFrontmatterDetailsElement({} as PostFrontmatter, {} as any),
    ).toThrow("A valid documentInstance is required");
  });

  it("serializes markup in browser via DOM outerHTML", () => {
    const html = renderFrontmatterMarkup(
      { title: "Browser Title" } as PostFrontmatter,
      createFrontmatterDetailsElement,
      {
        documentInstance: document,
      },
    );

    expect(html).toContain("markdown-frontmatter");
    expect(html).toContain("data-frontmatter=");
    expect(html).toContain("Frontmatter");
    expect(html).toContain("&quot;title&quot;: &quot;Browser Title&quot;");
  });

  it("uses global document by default in renderFrontmatterMarkup", () => {
    const html = renderFrontmatterMarkup(
      { title: "Default Document" } as PostFrontmatter,
      createFrontmatterElement,
    );
    expect(html).toContain("markdown-frontmatter");
    expect(html).toContain("Default Document");
  });

  it("falls back to XMLSerializer when outerHTML is not available", () => {
    const customRenderer = (_data: any, doc: Document) => {
      const el = doc.createElement("section");
      el.setAttribute("class", "xml-fallback");
      Object.defineProperty(el, "outerHTML", {
        value: undefined,
        configurable: true,
      });
      return el;
    };

    const html = renderFrontmatterMarkup(
      {} as PostFrontmatter,
      customRenderer,
      { documentInstance: document },
    );
    expect(html).toContain('class="xml-fallback"');
  });

  it("throws when no serializer is available", () => {
    const customRenderer = () => {
      const el = { outerHTML: undefined };
      return el as any;
    };

    const fakeDoc = {
      createElement: () => ({}),
      defaultView: {},
    } as any;

    const originalXml = (globalThis as any).XMLSerializer;
    try {
      delete (globalThis as any).XMLSerializer;
      expect(() =>
        renderFrontmatterMarkup({} as PostFrontmatter, customRenderer, {
          documentInstance: fakeDoc,
        }),
      ).toThrow("No serializer available for frontmatter DOM element.");
    } finally {
      (globalThis as any).XMLSerializer = originalXml;
    }
  });

  it("serializes markup via injected serializer for xmldom-style usage", () => {
    const fakeDocument = {
      createTextNode(text: string) {
        return {
          nodeType: 3,
          textContent: text,
        } as any;
      },
      createElement(tagName: string) {
        const node: any = {
          tagName,
          attributes: {},
          children: [],
          _text: "",
          setAttribute(name: string, value: string) {
            this.attributes[name] = value;
          },
          appendChild(child: any) {
            this.children.push(child);
          },
          set textContent(value: string) {
            this._text = value;
          },
          get textContent() {
            return this._text;
          },
        };

        return node;
      },
    } as unknown as Document;

    const serializeNode = (node: any): string => {
      if (node?.nodeType === 3) {
        return String(node.textContent || "");
      }
      const attrs = Object.entries(node.attributes || {})
        .map(([key, value]) => ` ${key}="${String(value)}"`)
        .join("");
      const text = node._text || "";
      const children = (node.children || [])
        .map((child: any) => serializeNode(child))
        .join("");
      return `<${node.tagName}${attrs}>${text}${children}</${node.tagName}>`;
    };

    const html = renderFrontmatterMarkup(
      { title: "Node Title" } as PostFrontmatter,
      createFrontmatterDetailsElement,
      { documentInstance: fakeDocument, serializeNode },
    );

    expect(html).toContain("<section");
    expect(html).toContain("data-frontmatter=");
    expect(html).toContain("Frontmatter");
    expect(html).toContain('"title": "Node Title"');
  });
});
