import {
  getBlueskyPostThread,
  type BlueskyThreadNode,
} from "../../subsystems/bluesky/client.js";
import {
  atUriToBskyWebUrl,
  isBlueskySiteEnabled,
  normalizeBlueskySiteConfig,
  type BlueskyCommentSort,
} from "../../utils/bluesky-config.js";
import { getSiteConfig } from "../../utils/site-config.js";
import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import blueskyThreadStyles from "./shadow-claw-bluesky-thread.css" with { type: "css" };
import blueskyThreadTemplate from "./shadow-claw-bluesky-thread.html" with { type: "html" };

const elementName = "shadow-claw-bluesky-thread";

function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) {
    return false;
  }
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

function formatTimestamp(iso?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  try {
    return date.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return date.toISOString();
  }
}

function parsePositiveInt(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function sortReplies(
  replies: BlueskyThreadNode[],
  sort: BlueskyCommentSort,
): BlueskyThreadNode[] {
  const list = replies.filter(
    (node) => node && !node.blocked && !node.notFound && node.post,
  );
  return [...list].sort((a, b) => {
    if (sort === "likes") {
      return (b.post?.likeCount || 0) - (a.post?.likeCount || 0);
    }
    const timeA =
      Date.parse(a.post?.record?.createdAt || a.post?.indexedAt || "") || 0;
    const timeB =
      Date.parse(b.post?.record?.createdAt || b.post?.indexedAt || "") || 0;
    return sort === "newest" ? timeB - timeA : timeA - timeB;
  });
}

export class ShadowClawBlueskyThread extends ShadowClawElement {
  static styles = blueskyThreadStyles;
  static template = blueskyThreadTemplate;

  static get observedAttributes(): string[] {
    return [
      "uri",
      "app-view",
      "max-depth",
      "max-replies",
      "heading",
      "sort",
      "force",
    ];
  }

  private _renderToken = 0;

  connectedCallback(): void {
    void this.loadThread();
  }

  attributeChangedCallback(
    _name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    if (oldValue !== newValue && this.isConnected) {
      void this.loadThread();
    }
  }

  async loadThread(): Promise<void> {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const siteConfig = getSiteConfig(this);
    // Strict opt-in guard: remain inert when site config disables Bluesky unless forced.
    if (
      siteConfig !== null &&
      !isBlueskySiteEnabled(siteConfig) &&
      !this.hasAttribute("force")
    ) {
      this.hidden = true;
      this.clearRegions();
      return;
    }

    const uri = (this.getAttribute("uri") || "").trim();
    if (!uri) {
      this.hidden = true;
      this.clearRegions();
      return;
    }

    this.hidden = false;
    const normalized = normalizeBlueskySiteConfig(siteConfig?.bluesky);
    const appViewUrl =
      (this.getAttribute("app-view") || "").trim() ||
      normalized.comments.appViewUrl ||
      normalized.appViewUrl;
    const maxDepth = parsePositiveInt(
      this.getAttribute("max-depth"),
      normalized.comments.maxDepth,
      1,
      10,
    );
    const maxReplies = parsePositiveInt(
      this.getAttribute("max-replies"),
      normalized.comments.maxReplies,
      1,
      200,
    );
    const heading =
      (this.getAttribute("heading") || "").trim() ||
      normalized.comments.heading;
    const sortAttr = (this.getAttribute("sort") || "").trim();
    const sort: BlueskyCommentSort =
      sortAttr === "newest" || sortAttr === "likes" || sortAttr === "oldest"
        ? sortAttr
        : normalized.comments.sort;

    const headingEl = root.querySelector('[data-region="heading"]');
    if (headingEl) {
      headingEl.textContent = heading;
    }

    const replyLink = root.querySelector(
      '[data-region="reply-link"]',
    ) as HTMLAnchorElement | null;
    const fallbackWebUrl = atUriToBskyWebUrl(uri);
    if (replyLink) {
      if (fallbackWebUrl || isSafeHttpsUrl(uri)) {
        replyLink.href = fallbackWebUrl || uri;
        replyLink.hidden = false;
      } else {
        replyLink.hidden = true;
      }
    }

    const token = ++this._renderToken;
    this.setStatus("Loading replies from Bluesky…", false);
    const repliesContainer = root.querySelector('[data-region="replies"]');
    const statsEl = root.querySelector(
      '[data-region="stats"]',
    ) as HTMLElement | null;
    if (repliesContainer) {
      repliesContainer.replaceChildren();
    }
    if (statsEl) {
      statsEl.hidden = true;
    }

    try {
      const { thread } = await getBlueskyPostThread({
        appViewUrl,
        uri,
        depth: maxDepth,
      });

      if (token !== this._renderToken) {
        return;
      }

      if (!thread || thread.notFound) {
        this.setStatus("Bluesky post not found.", false);
        return;
      }
      if (thread.blocked) {
        this.setStatus("This Bluesky thread is unavailable.", false);
        return;
      }

      const post = thread.post;
      if (post && replyLink) {
        const canonicalUrl = atUriToBskyWebUrl(post.uri, post.author?.handle);
        if (canonicalUrl) {
          replyLink.href = canonicalUrl;
          replyLink.hidden = false;
        }
      }

      if (post && statsEl) {
        const parts: string[] = [];
        const repliesCount = post.replyCount ?? 0;
        const repostsCount = post.repostCount ?? 0;
        const likesCount = post.likeCount ?? 0;
        parts.push(
          `${repliesCount} ${repliesCount === 1 ? "reply" : "replies"}`,
        );
        parts.push(
          `${repostsCount} ${repostsCount === 1 ? "repost" : "reposts"}`,
        );
        parts.push(`${likesCount} ${likesCount === 1 ? "like" : "likes"}`);
        statsEl.textContent = parts.join(" · ");
        statsEl.hidden = false;
      }

      const topReplies = sortReplies(thread.replies || [], sort);
      if (!topReplies.length) {
        this.setStatus(
          "No replies yet. Join the conversation on Bluesky.",
          false,
        );
        return;
      }

      this.clearStatus();
      if (repliesContainer) {
        const counter = { count: 0 };
        const fragment = document.createDocumentFragment();
        for (const node of topReplies) {
          if (counter.count >= maxReplies) {
            break;
          }
          fragment.appendChild(
            this.renderReplyNode(node, 1, maxDepth, maxReplies, sort, counter),
          );
        }
        repliesContainer.appendChild(fragment);
      }
    } catch (err: any) {
      if (token !== this._renderToken) {
        return;
      }
      const message =
        err instanceof Error ? err.message : "Failed to load Bluesky replies.";
      this.setStatus(message, true);
    }
  }

  private clearRegions(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    this.clearStatus();
    root.querySelector('[data-region="replies"]')?.replaceChildren();
    const statsEl = root.querySelector(
      '[data-region="stats"]',
    ) as HTMLElement | null;
    if (statsEl) {
      statsEl.hidden = true;
      statsEl.textContent = "";
    }
  }

  private clearStatus(): void {
    const statusEl = this.shadowRoot?.querySelector(
      '[data-region="status"]',
    ) as HTMLElement | null;
    if (statusEl) {
      statusEl.hidden = true;
      statusEl.classList.remove("bsky-thread__status--error");
      statusEl.replaceChildren();
    }
  }

  private setStatus(message: string, isError: boolean): void {
    const statusEl = this.shadowRoot?.querySelector(
      '[data-region="status"]',
    ) as HTMLElement | null;
    if (!statusEl) {
      return;
    }
    statusEl.hidden = false;
    statusEl.replaceChildren();
    statusEl.classList.toggle("bsky-thread__status--error", isError);

    const text = document.createElement("span");
    text.textContent = message;
    statusEl.appendChild(text);

    if (isError) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "bsky-thread__retry";
      retryBtn.textContent = "Retry";
      retryBtn.addEventListener("click", () => {
        void this.loadThread();
      });
      statusEl.appendChild(retryBtn);
    }
  }

  private renderReplyNode(
    node: BlueskyThreadNode,
    depth: number,
    maxDepth: number,
    maxReplies: number,
    sort: BlueskyCommentSort,
    counter: { count: number },
  ): HTMLElement {
    counter.count += 1;
    const post = node.post!;
    const article = document.createElement("article");
    article.className = "bsky-reply";

    const meta = document.createElement("div");
    meta.className = "bsky-reply__meta";

    if (isSafeHttpsUrl(post.author?.avatar)) {
      const img = document.createElement("img");
      img.className = "bsky-reply__avatar";
      img.src = post.author.avatar;
      img.alt = "";
      img.loading = "lazy";
      meta.appendChild(img);
    }

    const authorName = document.createElement("span");
    authorName.className = "bsky-reply__author";
    authorName.textContent =
      post.author?.displayName?.trim() || post.author?.handle || "Unknown";
    meta.appendChild(authorName);

    if (post.author?.handle) {
      const handle = document.createElement("span");
      handle.className = "bsky-reply__handle";
      handle.textContent = `@${post.author.handle}`;
      meta.appendChild(handle);
    }

    const ts = formatTimestamp(post.record?.createdAt || post.indexedAt);
    const postUrl = atUriToBskyWebUrl(post.uri, post.author?.handle);
    if (ts) {
      if (postUrl) {
        const link = document.createElement("a");
        link.className = "bsky-reply__time";
        link.href = postUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = ts;
        meta.appendChild(link);
      } else {
        const span = document.createElement("span");
        span.className = "bsky-reply__time";
        span.textContent = ts;
        meta.appendChild(span);
      }
    }

    article.appendChild(meta);

    const textEl = document.createElement("p");
    textEl.className = "bsky-reply__text";
    textEl.textContent =
      typeof post.record?.text === "string" ? post.record.text : "";
    article.appendChild(textEl);

    const counts = document.createElement("div");
    counts.className = "bsky-reply__counts";
    const likes = post.likeCount ?? 0;
    const replies = post.replyCount ?? 0;
    const likeSpan = document.createElement("span");
    likeSpan.textContent = `${likes} ${likes === 1 ? "like" : "likes"}`;
    counts.appendChild(likeSpan);
    const replySpan = document.createElement("span");
    replySpan.textContent = `${replies} ${replies === 1 ? "reply" : "replies"}`;
    counts.appendChild(replySpan);
    article.appendChild(counts);

    if (
      depth < maxDepth &&
      Array.isArray(node.replies) &&
      node.replies.length > 0
    ) {
      const childNodes = sortReplies(node.replies, sort);
      if (childNodes.length > 0 && counter.count < maxReplies) {
        const childrenWrap = document.createElement("div");
        childrenWrap.className = "bsky-reply__children";
        for (const child of childNodes) {
          if (counter.count >= maxReplies) {
            break;
          }
          childrenWrap.appendChild(
            this.renderReplyNode(
              child,
              depth + 1,
              maxDepth,
              maxReplies,
              sort,
              counter,
            ),
          );
        }
        article.appendChild(childrenWrap);
      }
    }

    return article;
  }
}

defineElement(elementName, ShadowClawBlueskyThread);
