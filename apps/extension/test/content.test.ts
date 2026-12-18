import { describe, expect, it, vi } from "vitest";
import { emptySchema, type ExtractionSchema } from "@scoutscrape/contracts";
import {
  autoDetect,
  buildSelector,
  checkNext,
  chooseKeyField,
  ContentController,
  deriveFields,
  detectChallenge,
  diagnose,
  extractRows,
  findGroups,
  findNextCandidates,
  isGeneratedToken,
  pickResult,
  proposeFromRect,
  qsa,
  safety,
} from "../src/content/core";
import { Picker } from "../src/content/overlay";
import { $, $$, loadFixture } from "./helpers";

const schema = (s: Partial<ExtractionSchema>): ExtractionSchema => ({ ...emptySchema(), ...s });

describe("selector generation", () => {
  it("classifies generated vs stable tokens", () => {
    for (const t of ["css-1x9k2pq", "x9k2pq", "Card_title__3xYz1", "a1b2c3d4e5", "item-12345", "sc-bdVaJa1", "9col"])
      expect(isGeneratedToken(t), t).toBe(true);
    for (const t of ["product-card", "col-md-6", "price", "btnPrimary", "result-link", "h-100"])
      expect(isGeneratedToken(t), t).toBe(false);
  });

  it("prefers stable attributes/ids and never uses generated classes", () => {
    loadFixture("products.html");
    expect(buildSelector($("#trap")).selector).toBe("#trap");
    const card = $$("article.product-card")[2];
    const d = buildSelector(card);
    expect(d.unique).toBe(true);
    expect(d.selector).not.toContain("css-1x9k2pq");
    const title = card.querySelector("h2 a")!;
    const t = buildSelector(title);
    expect(t.unique && t.includesTarget).toBe(true);
    expect(t.selector).not.toContain("css-1x9k2pq");
  });

  it("reports ambiguity and zero matches", () => {
    loadFixture("products.html");
    const amb = diagnose(".price", $(".price"));
    expect(amb.matchCount).toBe(9);
    expect(amb.warnings.join(" ")).toMatch(/Ambiguous/);
    const none = diagnose(".does-not-exist", null);
    expect(none.matchCount).toBe(0);
    expect(none.warnings.join(" ")).toMatch(/matches nothing/);
  });
});

describe("Similar mode (repeated groups)", () => {
  it("finds product cards and excludes the hidden template", () => {
    loadFixture("products.html");
    const target = $$("article.product-card h2 a")[2];
    const [best] = findGroups(target);
    expect(best.itemSelector).toBe('article[data-testid="product-card"]');
    expect(best.itemCount).toBe(8);
    expect(best.fieldMatchCount).toBe(8);
    expect(best.samples[2]).toBe("Green Mug");
  });

  it("finds directory listings even when one listing lacks a field", () => {
    loadFixture("directory.html");
    const [best] = findGroups($$(".listing h3")[1]);
    expect(best.itemCount).toBe(6);
    expect(qsa(document, best.itemSelector)).toHaveLength(6);
    expect(best.samples[0]).toBe("Kopi Kenangan Senja");
  });

  it("prefers table rows over cells", () => {
    loadFixture("table.html");
    const [best] = findGroups($$("#companies tbody td:nth-child(2)")[0]);
    expect(best.itemCount).toBe(7);
    expect(best.samples.slice(0, 2)).toEqual(["Bandung", "Surabaya"]);
  });

  it("finds article entries and list items", () => {
    loadFixture("articles.html");
    expect(findGroups($$("article time")[3])[0].itemCount).toBe(5);
    loadFixture("pagination/page-1.html");
    const g = findGroups($$(".result-link")[0])[0];
    expect(g.itemCount).toBe(4);
    expect(g.samples).toEqual(["Atlas Lamp", "Birch Shelf", "Cedar Stool", "Dune Rug"]);
  });

  it("pickResult reports a relative selector when inside the current item group", () => {
    loadFixture("products.html");
    const price = $$(".price")[1];
    const r = pickResult(price, 'article[data-testid="product-card"]');
    expect(r.suggestedName).toBe("price");
    expect(r.inItem).toMatchObject({ itemCount: 8, matchCount: 8 });
    expect(r.inItem!.relativeSelector).toBe("span.price");
  });
});

describe("extraction", () => {
  const productSchema = schema({
    item_selector: 'article[data-testid="product-card"]',
    fields: [
      { name: "title", field_type: "text", selector: "h2 a", relative_to_item: true },
      { name: "url", field_type: "link", selector: "h2 a", relative_to_item: true },
      { name: "price", field_type: "text", selector: ".price", relative_to_item: true },
      { name: "image", field_type: "image", selector: "img", relative_to_item: true },
      { name: "rating", field_type: "text", selector: ".rating", relative_to_item: true },
      { name: "page_title", field_type: "text", selector: "h1", relative_to_item: false },
    ],
  });

  it("extracts normalized rows with absolute URLs and never reads form values", () => {
    loadFixture("products.html");
    const r = extractRows(productSchema);
    expect(r.ok).toBe(true);
    expect(r.itemCount).toBe(8);
    expect(r.rows[0]).toEqual({
      title: "Blue Mug",
      url: "http://localhost:8000/p/blue-mug?ref=grid",
      price: "Rp 45.000",
      image: "http://localhost:8000/img/mug.svg",
      rating: "4.5 ★",
      page_title: "Mugs",
    });
    expect(r.rows[2].title).toBe("Green Mug");
    expect(r.rows[7].rating).toBeNull();
    const dump = JSON.stringify(r);
    expect(dump).not.toContain("hunter2-secret");
    expect(dump).not.toContain("hidden-token-value");
    expect(dump).not.toContain("TEMPLATE");
  });

  it("respects preview limits", () => {
    loadFixture("products.html");
    expect(extractRows(productSchema, document, 5).rows).toHaveLength(5);
  });

  it("fails visibly on broken selectors instead of returning empty success", () => {
    loadFixture("products.html");
    const gone = extractRows({ ...productSchema, item_selector: ".product-tile" });
    expect(gone.ok).toBe(false);
    expect(gone.error?.code).toBe("no_items");
    const invalid = extractRows({ ...productSchema, item_selector: "article[[" });
    expect(invalid.error?.code).toBe("invalid_selector");
    const missingField = extractRows({
      ...productSchema,
      fields: [...productSchema.fields, { name: "sku", field_type: "text", selector: ".sku", relative_to_item: true }],
    });
    expect(missingField.ok).toBe(true);
    expect(missingField.warnings.join(" ")).toMatch(/"sku" matched nothing/);
    const nothing = extractRows(schema({ item_selector: "article.product-card", fields: [{ name: "x", field_type: "text", selector: ".nope", relative_to_item: true }] }));
    expect(nothing.ok).toBe(false);
    expect(nothing.error?.code).toBe("no_matches");
  });

  it("warns when a page-level field is ambiguous", () => {
    loadFixture("products.html");
    const r = extractRows(schema({ fields: [{ name: "price", field_type: "text", selector: ".price", relative_to_item: false }] }));
    expect(r.rows).toEqual([{ price: "Rp 45.000" }]);
    expect(r.warnings.join(" ")).toMatch(/ambiguous/);
  });
});

describe("Auto Detect", () => {
  it("proposes the table with header names and a link column", () => {
    loadFixture("table.html");
    const [top] = autoDetect();
    expect(top.kind).toBe("table");
    expect(top.itemCount).toBe(7);
    expect(top.fields.map((f) => f.name)).toEqual(["Company", "City", "Employees", "Website", "Website_url"]);
    expect(top.sampleRows[0]).toMatchObject({ Company: "PT Arunika Data", City: "Bandung", Website_url: "https://arunika.example.invalid/" });
    expect(top.recordKeyField).toBe("Website_url");
    expect(top.reason).toMatch(/header row found/);
  });

  it("proposes the article list with useful fields", () => {
    loadFixture("articles.html");
    const [top] = autoDetect();
    expect(top.kind).toBe("article-list");
    expect(top.itemCount).toBe(5);
    const names = top.fields.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["title", "url", "author", "date", "summary"]));
    expect(names.some((n) => /^text/.test(n))).toBe(false);
    expect(top.sampleRows[1]).toMatchObject({ title: "Heavy rain forecast for the weekend", author: "Budi Santoso" });
    expect(top.recordKeyField).toBe("url");
  });

  it("ranks product cards above the navigation menu", () => {
    loadFixture("products.html");
    const proposals = autoDetect();
    expect(proposals[0].kind).toBe("cards");
    expect(proposals[0].itemCount).toBe(8);
    expect(proposals[0].fields.map((f) => f.field_type)).toEqual(expect.arrayContaining(["text", "link", "image"]));
    const nav = proposals.find((p) => p.itemSelector?.includes("li"));
    if (nav) expect(nav.confidence).toBeLessThan(proposals[0].confidence);
  });

  it("finds directory listings with a record key", () => {
    loadFixture("directory.html");
    const [top] = autoDetect();
    expect(top.itemCount).toBe(6);
    expect(top.fields.map((f) => f.name)).toEqual(expect.arrayContaining(["name", "category", "address", "telephone", "link"]));
    expect(top.sampleRows[3].link).toBeNull();
  });
});

describe("pagination and safety", () => {
  it("detects the rel=next link and ignores the purchase button", () => {
    loadFixture("pagination/page-1.html");
    const [first, ...rest] = findNextCandidates();
    expect(first.href).toBe("http://localhost:8000/pagination/page-2.html");
    expect(first.safe).toBe(true);
    expect([first, ...rest].some((c) => /buy/i.test(c.text))).toBe(false);
    expect(checkNext(first.selector)).toMatchObject({ found: true, disabled: false, safe: true });
  });

  it("reports a disabled next control on the last page", () => {
    loadFixture("pagination/page-3.html");
    const c = checkNext(".page-next");
    expect(c.found && c.disabled).toBe(true);
    expect(checkNext("a[rel=next]").found).toBe(false);
  });

  it("refuses form submits, purchase actions and cross-origin links", () => {
    loadFixture("pagination/page-1.html");
    expect(safety($("button.buy")).safe).toBe(false);
    document.body.insertAdjacentHTML("beforeend", '<a id="x" href="https://other.example/next">Next</a><a id="d" href="/del">Delete all</a>');
    expect(safety($("#x")).safe).toBe(false);
    expect(safety($("#d")).safe).toBe(false);
  });

  it("detects access challenges", () => {
    loadFixture("products.html");
    expect(detectChallenge()).toBeNull();
    document.body.insertAdjacentHTML("beforeend", '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>');
    expect(detectChallenge()).toMatch(/CAPTCHA/);
  });
});

describe("fields and rectangle proposals", () => {
  it("chooses a unique link as record key only when it identifies rows", () => {
    const fields = [
      { name: "cat", field_type: "link" as const, selector: "a", relative_to_item: true },
      { name: "url", field_type: "link" as const, selector: "h2 a", relative_to_item: true },
    ];
    const rows = [
      { cat: "http://x/c", url: "http://x/1" },
      { cat: "http://x/c", url: "http://x/2" },
    ];
    expect(chooseKeyField(fields, rows)).toBe("url");
    expect(chooseKeyField(fields, rows.slice(0, 1))).toBeNull();
  });

  it("derives fields limited to the selected region", () => {
    loadFixture("products.html");
    const cards = $$("article.product-card").slice(0, 8);
    const onlyPrice = deriveFields(cards, { within: (el) => el.classList.contains("price") });
    expect(onlyPrice.map((f) => f.name)).toEqual(["price"]);
  });

  it("proposes a repeated group plus a fields-only fallback from selected elements", () => {
    loadFixture("products.html");
    const els = $$("article.product-card").slice(0, 2).flatMap((c) => [c.querySelector("h2 a")!, c.querySelector(".price")!]);
    const proposals = proposeFromRect(els);
    expect(proposals[0].itemSelector).toBe('article[data-testid="product-card"]');
    expect(proposals[0].itemCount).toBe(8);
    expect(proposals[0].fields.map((f) => f.name)).toEqual(expect.arrayContaining(["title", "price"]));
    expect(proposals.at(-1)!.kind).toBe("fields");
  });
});

describe("click picker", () => {
  it("suppresses page clicks only while active and restores them after", () => {
    loadFixture("products.html");
    const pageHandler = vi.fn((e: Event) => e.preventDefault()); // jsdom cannot navigate
    document.addEventListener("click", pageHandler);
    const onPick = vi.fn();
    const picker = new Picker("field", onPick, vi.fn());
    picker.start();
    const trap = $("#trap");
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    trap.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(pageHandler).not.toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledWith(trap);
    expect(picker.isActive).toBe(false);
    expect(document.querySelector("[data-scoutscrape-overlay]")).toBeNull();
    trap.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(pageHandler).toHaveBeenCalledTimes(1);
    document.removeEventListener("click", pageHandler);
  });

  it("Escape cancels selection and removes the overlay", () => {
    loadFixture("products.html");
    const onCancel = vi.fn();
    const picker = new Picker("field", vi.fn(), onCancel);
    picker.start();
    expect(document.querySelector("[data-scoutscrape-overlay]")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onCancel).toHaveBeenCalled();
    expect(document.querySelector("[data-scoutscrape-overlay]")).toBeNull();
  });

  it("controller answers validated requests and emits pick events", async () => {
    loadFixture("products.html");
    const events: unknown[] = [];
    const c = new ContentController((e) => events.push(e));
    expect(await c.handle({ type: "PING" })).toMatchObject({ ok: true });
    await c.handle({ type: "START_PICK", mode: "similar", itemSelector: null });
    $$(".price")[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(events[0]).toMatchObject({ type: "PICK_RESULT", mode: "similar" });
    const info = (await c.handle({ type: "PAGE_INFO" })) as { ok: true; data: { url: string; challenge: null } };
    expect(info.data.url).toBe("http://localhost:8000/products.html");
    expect(info.data.challenge).toBeNull();
  });
});
