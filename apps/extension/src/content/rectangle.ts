/** Rectangle mode logic: find visible DOM elements inside a drawn region and propose fields/groups. */
import type { FieldDef, Proposal } from "@scoutscrape/contracts";
import { emptySchema } from "@scoutscrape/contracts";
import { isFieldEligible, isOverlay, isVisible, layoutAvailable, ownText, suggestName, suggestType, uniqueName } from "./dom";
import { extractRows } from "./extract";
import { chooseKeyField, deriveFields } from "./fields";
import { buildSelector, qsa } from "./selector";
import { findGroups } from "./similar";

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MIN_OVERLAP = 0.6;
const MAX_ELEMENTS = 300;

function isLeafish(el: Element): boolean {
  return el.tagName === "IMG" || (el.tagName === "A" && el.hasAttribute("href")) || !!ownText(el);
}

/** Visible field-eligible elements whose box lies mostly inside `rect` and that are not covered by something else. */
export function elementsInRect(rect: Rect, doc: Document = document): Element[] {
  const out: Element[] = [];
  for (const el of doc.body.querySelectorAll("*")) {
    if (!isLeafish(el) || !isFieldEligible(el)) continue;
    const r = el.getBoundingClientRect();
    const area = r.width * r.height;
    if (area <= 0) continue;
    const ix = Math.min(r.right, rect.right) - Math.max(r.left, rect.left);
    const iy = Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top);
    if (ix <= 0 || iy <= 0 || (ix * iy) / area < MIN_OVERLAP) continue;
    if (layoutAvailable() && typeof doc.elementsFromPoint === "function") {
      const cx = (Math.max(r.left, rect.left) + Math.min(r.right, rect.right)) / 2;
      const cy = (Math.max(r.top, rect.top) + Math.min(r.bottom, rect.bottom)) / 2;
      const inViewport = cx >= 0 && cy >= 0 && cx <= doc.documentElement.clientWidth && cy <= doc.documentElement.clientHeight;
      if (inViewport) {
        const stack = doc.elementsFromPoint(cx, cy).filter((e) => !isOverlay(e));
        const top = stack[0];
        if (!stack.includes(el) || !top || !(top === el || el.contains(top) || top.contains(el))) continue;
      }
    }
    out.push(el);
    if (out.length >= MAX_ELEMENTS) break;
  }
  return out;
}

function fieldsOnly(elements: Element[], doc: Document): Proposal | null {
  const used = new Set<string>();
  const fields: FieldDef[] = [];
  for (const el of elements) {
    if (fields.length >= 10) break;
    const type = el.tagName === "A" && !ownText(el) ? "link" : suggestType(el);
    const diag = buildSelector(el, doc);
    if (fields.some((f) => f.selector === diag.selector && f.field_type === type)) continue;
    fields.push({
      name: uniqueName(suggestName(el, type), used),
      field_type: type,
      selector: diag.selector,
      relative_to_item: false,
      explanation: diag.explanation,
    });
  }
  if (!fields.length) return null;
  const schema = { ...emptySchema(), fields };
  const result = extractRows(schema, doc);
  return {
    id: "fields-1",
    kind: "fields",
    itemSelector: null,
    fields,
    itemCount: 1,
    sampleRows: result.rows.slice(0, 1),
    recordKeyField: null,
    confidence: 0.4,
    reason: `${fields.length} individual elements inside the selection (one record per page).`,
  };
}

export function proposeFromRect(elements: Element[], doc: Document = document): Proposal[] {
  if (!elements.length) return [];
  const tally = new Map<string, number>();
  for (const el of elements.slice(0, 60)) {
    const g = findGroups(el, 1)[0];
    if (g) tally.set(g.itemSelector, (tally.get(g.itemSelector) ?? 0) + 1);
  }
  const proposals: Proposal[] = [];
  const inRegion = (fieldEl: Element) => elements.some((e) => e === fieldEl || fieldEl.contains(e) || e.contains(fieldEl));
  for (const [itemSelector, votes] of [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2)) {
    const items = qsa(doc, itemSelector).filter(isVisible);
    const touched = items.filter((it) => elements.some((e) => it.contains(e)));
    if (items.length < 2 || touched.length === 0) continue;
    const fields = deriveFields(items, { rep: touched[0], within: inRegion });
    if (!fields.length) continue;
    const result = extractRows({ ...emptySchema(), item_selector: itemSelector, fields }, doc);
    if (!result.ok) continue;
    proposals.push({
      id: `group-${proposals.length + 1}`,
      kind: touched.length > 1 ? "cards" : "repeated",
      itemSelector,
      fields,
      itemCount: items.length,
      sampleRows: result.rows.slice(0, 5),
      recordKeyField: chooseKeyField(fields, result.rows),
      confidence: Math.min(0.95, 0.5 + 0.1 * Math.min(4, touched.length) + 0.05 * Math.min(2, votes / 5)),
      reason: `${touched.length} of ${items.length} repeated items intersect the selection; ${fields.length} fields inside it.`,
    });
  }
  const single = fieldsOnly(elements, doc);
  if (single) proposals.push(single);
  return proposals;
}
