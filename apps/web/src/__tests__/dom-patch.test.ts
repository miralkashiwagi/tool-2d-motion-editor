import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getNodeKey,
  morphChildren,
  moveOrInsertNode,
  patchHtml,
} from "../dom-patch";

interface MockAttr {
  name: string;
  localName: string;
  namespaceURI: string | null;
  value: string;
}

class MockNode {
  nodeType: number;
  nodeValue: string | null = null;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  ownerDocument: MockDocument;
  isConnected = false;

  constructor(nodeType: number, ownerDocument: MockDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx === -1 || idx + 1 >= this.parentNode.childNodes.length) return null;
    return this.parentNode.childNodes[idx + 1];
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.childNodes = val ? [new MockText(val, this.ownerDocument)] : [];
    for (const c of this.childNodes) {
      c.parentNode = this;
      c.setConnectedRecursive(this.isConnected);
    }
  }

  setConnectedRecursive(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.childNodes) {
      c.setConnectedRecursive(connected);
    }
  }

  setOwnerDocumentRecursive(doc: MockDocument): void {
    this.ownerDocument = doc;
    for (const c of this.childNodes) {
      c.setOwnerDocumentRecursive(doc);
    }
  }

  appendChild<T extends MockNode>(node: T): T {
    return this.insertBefore(node, null);
  }

  insertBefore<T extends MockNode>(node: T, before: MockNode | null): T {
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
    node.parentNode = this;
    if (node.ownerDocument !== this.ownerDocument) {
      node.setOwnerDocumentRecursive(this.ownerDocument);
    }
    if (before === null) {
      this.childNodes.push(node);
    } else {
      const idx = this.childNodes.indexOf(before);
      if (idx === -1) {
        this.childNodes.push(node);
      } else {
        this.childNodes.splice(idx, 0, node);
      }
    }
    node.setConnectedRecursive(this.isConnected);
    return node;
  }

  removeChild<T extends MockNode>(node: T): T {
    const idx = this.childNodes.indexOf(node);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      node.setConnectedRecursive(false);
    }
    return node;
  }
}

class MockText extends MockNode {
  constructor(text: string, ownerDocument: MockDocument) {
    super(3, ownerDocument);
    this.nodeValue = text;
  }
}

class MockDocumentFragment extends MockNode {
  constructor(ownerDocument: MockDocument) {
    super(11, ownerDocument);
  }
}

class MockElement extends MockNode {
  tagName: string;
  namespaceURI: string | null;
  private attrMap = new Map<string, MockAttr>();
  moveBeforeCalls: Array<{ node: MockNode; before: MockNode | null }> = [];

  value = "";
  checked = false;
  selected = false;

  constructor(
    tagName: string,
    ownerDocument: MockDocument,
    namespaceURI: string | null = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, ownerDocument);
    this.tagName = namespaceURI === "http://www.w3.org/1999/xhtml" ? tagName.toUpperCase() : tagName;
    this.namespaceURI = namespaceURI;
  }

  get attributes(): MockAttr[] {
    return Array.from(this.attrMap.values());
  }

  get type(): string {
    return this.getAttribute("type") ?? "text";
  }

  getAttribute(name: string): string | null {
    return this.attrMap.get(name)?.value ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrMap.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrMap.set(name, {
      name,
      localName: name,
      namespaceURI: null,
      value: String(value),
    });
    if (this.tagName === "INPUT" && name === "value") {
      this.value = String(value);
    }
    if (this.tagName === "INPUT" && name === "checked") {
      this.checked = true;
    }
    if (this.tagName === "OPTION" && name === "selected") {
      this.selected = true;
    }
  }

  removeAttribute(name: string): void {
    this.attrMap.delete(name);
  }

  hasAttributeNS(ns: string | null, localName: string): boolean {
    for (const attr of this.attrMap.values()) {
      if (attr.namespaceURI === ns && attr.localName === localName) return true;
    }
    return false;
  }

  getAttributeNS(ns: string | null, localName: string): string | null {
    for (const attr of this.attrMap.values()) {
      if (attr.namespaceURI === ns && attr.localName === localName) return attr.value;
    }
    return null;
  }

  setAttributeNS(ns: string | null, name: string, value: string): void {
    const localName = name.includes(":") ? name.split(":")[1] : name;
    this.attrMap.set(name, {
      name,
      localName,
      namespaceURI: ns,
      value: String(value),
    });
  }

  removeAttributeNS(ns: string | null, localName: string): void {
    for (const [k, attr] of this.attrMap.entries()) {
      if (attr.namespaceURI === ns && attr.localName === localName) {
        this.attrMap.delete(k);
      }
    }
  }

  moveBefore(node: MockNode, before: MockNode | null): void {
    if (!this.isConnected || !node.isConnected || node.parentNode === null) {
      throw new Error("HierarchyRequestError: moveBefore requires connected nodes");
    }
    this.moveBeforeCalls.push({ node, before });
    this.insertBefore(node, before);
  }
}

class MockTemplateElement extends MockElement {
  content: MockDocumentFragment;

  constructor(ownerDocument: MockDocument) {
    super("template", ownerDocument);
    this.content = new MockDocumentFragment(ownerDocument);
  }
}

class MockDocument {
  activeElement: MockElement | null = null;
  head: MockElement;
  body: MockElement;

  constructor() {
    this.head = new MockElement("head", this);
    this.body = new MockElement("body", this);
    this.head.isConnected = true;
    this.body.isConnected = true;
  }

  createDocumentFragment(): MockDocumentFragment {
    return new MockDocumentFragment(this);
  }

  querySelector(selector: string): MockElement | null {
    if (selector !== "template") return null;
    for (const child of this.head.childNodes) {
      if (child instanceof MockTemplateElement) return child;
    }
    for (const child of this.body.childNodes) {
      if (child instanceof MockTemplateElement) return child;
    }
    return null;
  }
}

function parseMiniHtml(html: string, doc: MockDocument): MockDocumentFragment {
  const frag = new MockDocumentFragment(doc);
  const stack: Array<{ node: MockNode; ns: string | null }> = [
    { node: frag, ns: "http://www.w3.org/1999/xhtml" },
  ];
  const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  const attrRe = /([a-zA-Z0-9:-]+)(?:="([^"]*)")?/g;
  const voidTags = new Set(["input", "line", "path", "circle"]);

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match[4] !== undefined) {
      if (match[4].length > 0) {
        stack[stack.length - 1].node.appendChild(new MockText(match[4], doc));
      }
      continue;
    }
    const isClose = match[1] === "/";
    const tag = match[2];
    const rawAttrs = match[3] ?? "";
    const selfClosing = rawAttrs.trim().endsWith("/") || voidTags.has(tag.toLowerCase());

    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const parentEntry = stack[stack.length - 1];
    const ns =
      tag.toLowerCase() === "svg"
        ? "http://www.w3.org/2000/svg"
        : parentEntry.ns;
    const el = new MockElement(tag, doc, ns);
    const cleanedAttrs = rawAttrs.replace(/\/\s*$/, "");
    let attrMatch: RegExpExecArray | null;
    attrRe.lastIndex = 0;
    while ((attrMatch = attrRe.exec(cleanedAttrs)) !== null) {
      const attrName = attrMatch[1];
      const attrVal = attrMatch[2] ?? "";
      el.setAttribute(attrName, attrVal);
    }
    if (el.tagName === "TEXTAREA") {
      // Text content will be appended before closing tag
    }
    parentEntry.node.appendChild(el);
    if (el.tagName === "OPTION" && el.hasAttribute("selected")) {
      const parentEl = parentEntry.node;
      if (parentEl instanceof MockElement && parentEl.tagName === "SELECT") {
        parentEl.value = el.getAttribute("value") ?? "";
      }
    }
    if (!selfClosing) {
      stack.push({ node: el, ns });
    }
  }
  return frag;
}

describe("dom-patch", () => {
  const originalDocument = (globalThis as { Document?: unknown }).Document;

  afterEach(() => {
    (globalThis as { Document?: unknown }).Document = originalDocument;
  });

  function setupMockDocumentParseHTMLUnsafe() {
    const parseSpy = vi.fn((raw: string) => {
      const doc = new MockDocument();
      const tpl = new MockTemplateElement(doc);
      const inner = raw.replace(/^<template>/, "").replace(/<\/template>$/, "");
      const frag = parseMiniHtml(inner, doc);
      for (const child of Array.from(frag.childNodes)) {
        tpl.content.appendChild(child);
      }
      doc.head.appendChild(tpl);
      return doc;
    });
    (globalThis as { Document?: unknown }).Document = {
      parseHTMLUnsafe: parseSpy,
    };
    return parseSpy;
  }

  it("extracts keys in priority order and ignores empty values", () => {
    const doc = new MockDocument();
    const el = new MockElement("div", doc);
    expect(getNodeKey(el as unknown as Node)).toBeNull();

    el.setAttribute("data-ev-idx", "3");
    expect(getNodeKey(el as unknown as Node)).toBe("3");

    el.setAttribute("data-box-id", "hit_1");
    expect(getNodeKey(el as unknown as Node)).toBe("hit_1");

    el.setAttribute("data-slot-id", "slot_a");
    expect(getNodeKey(el as unknown as Node)).toBe("slot_a");

    el.setAttribute("data-bone-id", "hips");
    expect(getNodeKey(el as unknown as Node)).toBe("hips");

    el.setAttribute("id", "boneRoleInput");
    expect(getNodeKey(el as unknown as Node)).toBe("boneRoleInput");

    el.setAttribute("data-morph-key", "bone:hips");
    expect(getNodeKey(el as unknown as Node)).toBe("bone:hips");

    el.setAttribute("data-morph-key", "");
    expect(getNodeKey(el as unknown as Node)).toBe("boneRoleInput");
  });

  it("uses moveBefore for connected existing nodes and insertBefore for disconnected new nodes", () => {
    const doc = new MockDocument();
    const parent = new MockElement("div", doc);
    doc.body.appendChild(parent);

    const a = new MockElement("span", doc);
    const b = new MockElement("span", doc);
    parent.appendChild(a);
    parent.appendChild(b);

    moveOrInsertNode(parent as unknown as Node, b as unknown as Node, a as unknown as Node);
    expect(parent.moveBeforeCalls).toHaveLength(1);
    expect(parent.childNodes).toEqual([b, a]);

    const newChild = new MockElement("span", doc);
    expect(() =>
      moveOrInsertNode(parent as unknown as Node, newChild as unknown as Node, b as unknown as Node),
    ).not.toThrow();
    expect(parent.moveBeforeCalls).toHaveLength(1);
    expect(parent.childNodes).toEqual([newChild, b, a]);
  });

  it("patches with Document.parseHTMLUnsafe, reorders keyed elements via moveBefore, and removes extras", () => {
    const parseSpy = setupMockDocumentParseHTMLUnsafe();
    const doc = new MockDocument();
    const container = new MockElement("div", doc);
    doc.body.appendChild(container);

    patchHtml(
      container as unknown as Element,
      `<div data-bone-id="root" class="list-item">root</div><div data-bone-id="arm" class="list-item">arm</div>`,
    );
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(parseSpy.mock.calls[0][0]).toContain("<template>");
    const rootNode = container.childNodes[0] as MockElement;
    const armNode = container.childNodes[1] as MockElement;

    patchHtml(
      container as unknown as Element,
      `<div data-bone-id="arm" class="list-item selected">arm</div><div data-bone-id="head" class="list-item">head</div><div data-bone-id="root" class="list-item">root</div>`,
    );

    expect(container.childNodes).toHaveLength(3);
    expect(container.childNodes[0]).toBe(armNode);
    expect(container.childNodes[2]).toBe(rootNode);
    expect(armNode.getAttribute("class")).toBe("list-item selected");
    expect((container.childNodes[1] as MockElement).getAttribute("data-bone-id")).toBe("head");
    expect(container.moveBeforeCalls.length).toBeGreaterThanOrEqual(1);

    patchHtml(
      container as unknown as Element,
      `<div data-bone-id="arm" class="list-item">arm</div>`,
    );
    expect(container.childNodes).toEqual([armNode]);
    expect(rootNode.parentNode).toBeNull();
  });

  it("preserves focused number input value when numerically equal, and syncs checkboxes, textareas, and selects", () => {
    setupMockDocumentParseHTMLUnsafe();
    const doc = new MockDocument();
    const container = new MockElement("div", doc);
    doc.body.appendChild(container);

    patchHtml(
      container as unknown as Element,
      `<input type="number" id="sx" value="1.00" /><input type="checkbox" id="chk" checked /><textarea id="ta">hello</textarea><select id="sel"><option value="a">A</option><option value="b" selected>B</option></select>`,
    );

    const numInput = container.childNodes[0] as MockElement;
    const chkInput = container.childNodes[1] as MockElement;
    const textarea = container.childNodes[2] as MockElement;
    const select = container.childNodes[3] as MockElement;

    expect(numInput.value).toBe("1.00");
    expect(chkInput.checked).toBe(true);
    expect(textarea.value).toBe("");
    expect(select.value).toBe("b");

    // Simulate user editing focused number input ("1" while next attribute is "1.00")
    doc.activeElement = numInput;
    numInput.value = "1";
    patchHtml(
      container as unknown as Element,
      `<input type="number" id="sx" value="1.00" /><input type="checkbox" id="chk" /><textarea id="ta">world</textarea><select id="sel"><option value="a" selected>A</option><option value="b">B</option></select>`,
    );

    // Focused number input keeps "1" because Number("1") === Number("1.00")
    expect(numInput.value).toBe("1");
    expect(chkInput.checked).toBe(false);
    expect(textarea.value).toBe("world");
    expect(select.value).toBe("a");

    // If actual numeric value changes (e.g., to 2.00), it updates
    patchHtml(
      container as unknown as Element,
      `<input type="number" id="sx" value="2.00" /><input type="checkbox" id="chk" /><textarea id="ta">world</textarea><select id="sel"><option value="a" selected>A</option><option value="b">B</option></select>`,
    );
    expect(numInput.value).toBe("2.00");
  });

  it("handles direct select patching and SVG namespace matching", () => {
    setupMockDocumentParseHTMLUnsafe();
    const doc = new MockDocument();

    const select = new MockElement("select", doc);
    doc.body.appendChild(select);
    patchHtml(
      select as unknown as Element,
      `<option value="idle">idle</option><option value="attack" selected>attack</option>`,
    );
    expect(select.value).toBe("attack");

    const svgHolder = new MockElement("div", doc);
    doc.body.appendChild(svgHolder);
    patchHtml(
      svgHolder as unknown as Element,
      `<svg width="14" height="14"><path d="M1 1"/></svg>`,
    );
    const svgEl = svgHolder.childNodes[0] as MockElement;
    expect(svgEl.namespaceURI).toBe("http://www.w3.org/2000/svg");

    const nextFrag = parseMiniHtml(`<div data-morph-key="x"></div>`, doc);
    const curContainer = new MockElement("div", doc);
    curContainer.appendChild(svgEl);
    morphChildren(curContainer as unknown as Element, nextFrag as unknown as DocumentFragment);
    expect((curContainer.childNodes[0] as MockElement).tagName).toBe("DIV");
  });
});
