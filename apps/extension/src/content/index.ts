/**
 * Content script entry. Injected only after the user grants access to the
 * current origin, and only acts on validated messages from this extension.
 */
import { ContentRequestZ, errReply } from "@scoutscrape/contracts";
import { ContentController } from "./core";

declare global {
  interface Window {
    __scoutscrapeContent?: boolean;
  }
}

if (!window.__scoutscrapeContent) {
  window.__scoutscrapeContent = true;
  const controller = new ContentController((event) => {
    chrome.runtime.sendMessage(event).catch(() => undefined); // side panel may be closed
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    const parsed = ContentRequestZ.safeParse(msg);
    if (!parsed.success) {
      sendResponse(errReply("invalid_message", parsed.error.issues[0]?.message ?? "Invalid message"));
      return false;
    }
    void controller.handle(parsed.data).then(sendResponse);
    return true; // async response
  });

  // If the page is being unloaded mid-selection, make sure nothing lingers.
  window.addEventListener("pagehide", () => controller.stopSelection());
}
