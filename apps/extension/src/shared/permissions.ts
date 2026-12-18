/**
 * Per-origin host permissions. ScoutScrape has no install-time host access;
 * the user grants one origin at a time from the side panel and can revoke it.
 */

export interface SiteSupport {
  supported: boolean;
  reason: string | null;
  origin: string | null;
  pattern: string | null;
}

const STORE_HOSTS = ["chromewebstore.google.com", "chrome.google.com"];

export function siteSupport(url: string | null | undefined): SiteSupport {
  if (!url) return { supported: false, reason: "No page selected. Click the ScoutScrape toolbar icon while viewing the page.", origin: null, pattern: null };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { supported: false, reason: "This tab has no readable URL.", origin: null, pattern: null };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    return {
      supported: false,
      reason: `${u.protocol.replace(":", "")}: pages (browser settings, extensions, local files, PDFs) cannot be scraped.`,
      origin: null,
      pattern: null,
    };
  if (STORE_HOSTS.includes(u.hostname)) return { supported: false, reason: "Chrome does not allow extensions to run on the Web Store.", origin: null, pattern: null };
  return { supported: true, reason: null, origin: u.origin, pattern: originPattern(u) };
}

/** Exact-origin match pattern, e.g. https://example.com/* or http://localhost:8000/* */
export function originPattern(u: URL): string {
  return `${u.protocol}//${u.host}/*`;
}

export async function hasAccess(pattern: string): Promise<boolean> {
  return chrome.permissions.contains({ origins: [pattern] });
}

/** Must be called directly from a user gesture (button click) in an extension page. */
export function requestAccess(pattern: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [pattern] });
}

export async function revokeAccess(pattern: string): Promise<boolean> {
  return chrome.permissions.remove({ origins: [pattern] });
}

export async function grantedOrigins(): Promise<string[]> {
  const p = await chrome.permissions.getAll();
  return p.origins ?? [];
}

/** Inject the content script into a tab we have access to (idempotent). */
export async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (pong?.ok) return;
  } catch {
    /* not injected yet */
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}
