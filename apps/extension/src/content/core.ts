/**
 * Content-side controller: turns validated ContentRequests into replies and
 * selection events. Used by the real content script (index.ts) and by the
 * Playwright fixture tests (bundled as a global without chrome APIs).
 * It only reads the page in response to an explicit request.
 */
import type { ContentEvent, ContentRequest, PickResult, Reply } from "@scoutscrape/contracts";
import { errReply, okReply } from "@scoutscrape/contracts";
import { isVisible, suggestName, suggestType, textOf } from "./dom";
import { autoDetect } from "./autodetect";
import { detectChallenge, extractRows, pageFingerprint } from "./extract";
import { Highlighter, Picker, RectangleTool } from "./overlay";
import { checkNext, clickNext, findNextCandidates } from "./pagination";
import { elementsInRect, proposeFromRect } from "./rectangle";
import { buildSelector, qsa, queryIn, relativeSelectorAcross } from "./selector";
import { evaluateGroup, findGroups } from "./similar";

export const CONTENT_VERSION = "0.1.0";

export function pickResult(el: Element, itemSelector: string | null, doc: Document = document): PickResult {
  const type = suggestType(el);
  let inItem: PickResult["inItem"] = null;
  if (itemSelector) {
    const items = qsa(doc, itemSelector).filter(isVisible);
    const item = items.find((i) => i === el || i.contains(el));
    if (item) {
      const rel = relativeSelectorAcross(el, item, items);
      if (rel)
        inItem = {
          itemSelector,
          relativeSelector: rel.selector,
          itemCount: items.length,
          matchCount: Math.round(rel.coverage * items.length),
        };
    }
  }
  return {
    tag: el.tagName.toLowerCase(),
    textPreview: (textOf(el) ?? "").slice(0, 120),
    suggestedType: type,
    suggestedName: suggestName(el, type),
    pageSelector: buildSelector(el, doc),
    inItem,
    groups: findGroups(el),
  };
}

export class ContentController {
  private picker: Picker | null = null;
  private rect: RectangleTool | null = null;
  private readonly highlighter = new Highlighter();

  constructor(
    private readonly emit: (event: ContentEvent) => void,
    private readonly doc: Document = document,
  ) {}

  stopSelection(): void {
    this.picker?.stop();
    this.rect?.stop();
    this.picker = this.rect = null;
  }

  async handle(req: ContentRequest): Promise<Reply<unknown>> {
    try {
      return this.dispatch(req);
    } catch (e) {
      return errReply("content_error", e instanceof Error ? e.message : String(e));
    }
  }

  private dispatch(req: ContentRequest): Reply<unknown> {
    const doc = this.doc;
    switch (req.type) {
      case "PING":
        return okReply({ version: CONTENT_VERSION, url: doc.location.href });
      case "START_PICK": {
        this.stopSelection();
        this.highlighter.clear();
        const mode = req.mode;
        this.picker = new Picker(
          mode === "next" ? "control" : "field",
          (el) => {
            this.picker = null;
            const result = pickResult(el, req.itemSelector, doc);
            this.emit({ type: "PICK_RESULT", mode, result, next: mode === "next" ? checkNext(result.pageSelector.selector, doc) : null });
          },
          () => {
            this.picker = null;
            this.emit({ type: "SELECTION_ENDED", reason: "cancelled" });
          },
        );
        this.picker.start();
        return okReply({ started: true });
      }
      case "START_RECTANGLE":
        this.stopSelection();
        this.highlighter.clear();
        this.rect = new RectangleTool(
          (r) => {
            this.rect = null;
            const elements = elementsInRect(r, doc);
            this.emit({ type: "RECT_RESULT", proposals: proposeFromRect(elements, doc), elementCount: elements.length });
          },
          () => {
            this.rect = null;
            this.emit({ type: "SELECTION_ENDED", reason: "cancelled" });
          },
        );
        this.rect.start();
        return okReply({ started: true });
      case "CANCEL_SELECTION":
        this.stopSelection();
        this.highlighter.clear();
        return okReply({ stopped: true });
      case "AUTO_DETECT":
        return okReply(autoDetect(doc));
      case "PREVIEW":
        return okReply(extractRows(req.schema, doc, req.limit));
      case "EXTRACT":
        return okReply(extractRows(req.schema, doc));
      case "FIND_NEXT":
        return okReply(findNextCandidates(doc));
      case "CHECK_NEXT":
        return okReply(checkNext(req.selector, doc));
      case "CLICK_NEXT": {
        const r = clickNext(req.selector, doc);
        return r.ok ? okReply(r) : errReply("next_not_clickable", r.reason);
      }
      case "HIGHLIGHT": {
        const els = req.scope
          ? qsa(doc, req.scope)
              .filter(isVisible)
              .map((i) => queryIn(i, req.selector))
              .filter((x): x is Element => !!x)
          : qsa(doc, req.selector).filter(isVisible);
        return okReply({ count: this.highlighter.show(els) });
      }
      case "CLEAR_HIGHLIGHT":
        this.highlighter.clear();
        return okReply({ cleared: true });
      case "PAGE_INFO":
        return okReply({ url: doc.location.href, title: doc.title, fingerprint: pageFingerprint(doc), challenge: detectChallenge(doc) });
      case "EVALUATE_GROUP":
        return okReply(evaluateGroup(req.itemSelector, req.relativeSelector, doc));
    }
  }
}

export * from "./dom";
export * from "./selector";
export * from "./similar";
export * from "./fields";
export * from "./extract";
export * from "./pagination";
export * from "./rectangle";
export * from "./autodetect";
