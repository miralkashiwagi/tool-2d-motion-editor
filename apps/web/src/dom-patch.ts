const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

const KEY_ATTRIBUTES = [
  "data-morph-key",
  "id",
  "data-bone-id",
  "data-slot-id",
  "data-box-id",
  "data-ev-idx",
] as const;

type DocumentWithParseHTMLUnsafe = typeof Document & {
  parseHTMLUnsafe?: (html: string) => Document;
};

type ParentWithMoveBefore = ParentNode &
  Node & {
    moveBefore?: (node: Node, child: Node | null) => void;
  };

function isHtmlElementTag(el: Element, tagUpper: string): boolean {
  return (
    el.tagName.toUpperCase() === tagUpper &&
    (el.namespaceURI === null || el.namespaceURI === HTML_NAMESPACE)
  );
}

function isSameElementKind(a: Element, b: Element): boolean {
  return a.tagName === b.tagName && a.namespaceURI === b.namespaceURI;
}

export function getNodeKey(node: Node): string | null {
  if (node.nodeType !== ELEMENT_NODE) return null;
  const el = node as Element;
  for (const attrName of KEY_ATTRIBUTES) {
    const val = el.getAttribute(attrName);
    if (val !== null && val !== "") {
      return val;
    }
  }
  return null;
}

export function parseHtmlFragment(
  html: string,
  ownerDoc: Document = document,
): DocumentFragment {
  const DocCtor =
    typeof Document !== "undefined"
      ? (Document as DocumentWithParseHTMLUnsafe)
      : undefined;

  if (DocCtor && typeof DocCtor.parseHTMLUnsafe === "function") {
    const parsedDoc = DocCtor.parseHTMLUnsafe(`<template>${html}</template>`);
    const tpl =
      parsedDoc.querySelector?.("template") ??
      parsedDoc.head?.firstElementChild ??
      parsedDoc.body?.firstElementChild;
    if (tpl && "content" in tpl) {
      return (tpl as HTMLTemplateElement).content;
    }
  }

  if (typeof DOMParser !== "undefined") {
    const parsedDoc = new DOMParser().parseFromString(
      `<template>${html}</template>`,
      "text/html",
    );
    const tpl =
      parsedDoc.querySelector?.("template") ??
      parsedDoc.head?.firstElementChild ??
      parsedDoc.body?.firstElementChild;
    if (tpl && "content" in tpl) {
      return (tpl as HTMLTemplateElement).content;
    }
  }

  if (typeof ownerDoc.createRange === "function") {
    const range = ownerDoc.createRange();
    const anchor = ownerDoc.body ?? ownerDoc.documentElement;
    if (anchor) {
      range.selectNodeContents(anchor);
    }
    return range.createContextualFragment(html);
  }

  return ownerDoc.createDocumentFragment();
}

export function moveOrInsertNode(
  parent: Node,
  node: Node,
  before: Node | null,
): void {
  if (
    node === before ||
    (node.parentNode === parent && node.nextSibling === before)
  ) {
    return;
  }

  const parentWithMove = parent as ParentWithMoveBefore;
  const canMoveBefore =
    typeof parentWithMove.moveBefore === "function" &&
    node.parentNode !== null &&
    Boolean(node.isConnected) &&
    Boolean(parent.isConnected) &&
    node.ownerDocument === parent.ownerDocument;

  if (canMoveBefore) {
    parentWithMove.moveBefore!(node, before);
    return;
  }

  parent.insertBefore(node, before);
}

function collectOptions(root: ParentNode): Element[] {
  const out: Element[] = [];
  const walk = (parent: ParentNode) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as Element;
      if (isHtmlElementTag(el, "OPTION")) {
        out.push(el);
      } else {
        walk(el);
      }
    }
  };
  walk(root);
  return out;
}

function getOptionValue(opt: Element): string {
  if (opt.hasAttribute("value")) {
    return opt.getAttribute("value") ?? "";
  }
  return opt.textContent ?? "";
}

function syncSelectValue(selectEl: HTMLSelectElement, nextContainer: ParentNode): void {
  const options = collectOptions(nextContainer);
  if (options.length === 0) return;

  let selectedOpt: Element | undefined;
  for (const opt of options) {
    if (opt.hasAttribute("selected")) {
      selectedOpt = opt;
    }
  }
  if (!selectedOpt) {
    selectedOpt = options.find((opt) => !opt.hasAttribute("disabled")) ?? options[0];
  }
  const targetValue = getOptionValue(selectedOpt);
  if (selectEl.value !== targetValue) {
    selectEl.value = targetValue;
  }
}

function syncAttributes(curEl: Element, nextEl: Element): void {
  for (const attr of Array.from(curEl.attributes)) {
    if (attr.namespaceURI) {
      if (!nextEl.hasAttributeNS(attr.namespaceURI, attr.localName)) {
        curEl.removeAttributeNS(attr.namespaceURI, attr.localName);
      }
    } else if (!nextEl.hasAttribute(attr.name)) {
      curEl.removeAttribute(attr.name);
    }
  }

  for (const attr of Array.from(nextEl.attributes)) {
    if (attr.namespaceURI) {
      if (curEl.getAttributeNS(attr.namespaceURI, attr.localName) !== attr.value) {
        curEl.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      }
    } else if (curEl.getAttribute(attr.name) !== attr.value) {
      curEl.setAttribute(attr.name, attr.value);
    }
  }
}

export function morphElement(curEl: Element, nextEl: Element): void {
  syncAttributes(curEl, nextEl);

  if (isHtmlElementTag(curEl, "INPUT")) {
    const inputEl = curEl as HTMLInputElement;
    const inputType = (
      curEl.getAttribute("type") ??
      inputEl.type ??
      "text"
    ).toLowerCase();

    if (inputType === "checkbox" || inputType === "radio") {
      const nextChecked = nextEl.hasAttribute("checked");
      if (inputEl.checked !== nextChecked) {
        inputEl.checked = nextChecked;
      }
    } else {
      const nextVal = nextEl.getAttribute("value") ?? "";
      if (inputEl.value !== nextVal) {
        const isFocusedNumber =
          inputEl.ownerDocument?.activeElement === inputEl &&
          inputType === "number" &&
          inputEl.value !== "" &&
          nextVal !== "" &&
          Number(inputEl.value) === Number(nextVal);
        if (!isFocusedNumber) {
          inputEl.value = nextVal;
        }
      }
    }
    return;
  }

  if (isHtmlElementTag(curEl, "TEXTAREA")) {
    const textareaEl = curEl as HTMLTextAreaElement;
    const nextVal = nextEl.textContent ?? "";
    if (textareaEl.value !== nextVal) {
      textareaEl.value = nextVal;
    }
    return;
  }

  if (isHtmlElementTag(curEl, "OPTION")) {
    const optionEl = curEl as HTMLOptionElement;
    const nextSel = nextEl.hasAttribute("selected");
    if (optionEl.selected !== nextSel) {
      optionEl.selected = nextSel;
    }
    morphChildren(curEl, nextEl);
    return;
  }

  if (isHtmlElementTag(curEl, "SELECT")) {
    morphChildren(curEl, nextEl);
    syncSelectValue(curEl as HTMLSelectElement, nextEl);
    return;
  }

  morphChildren(curEl, nextEl);
}

function claimKeyedElement(
  keyedMap: Map<string, Element[]>,
  key: string,
  nextEl: Element,
): Element | null {
  const candidates = keyedMap.get(key);
  if (!candidates || candidates.length === 0) return null;

  const matchIdx = candidates.findIndex((cand) => isSameElementKind(cand, nextEl));
  if (matchIdx === -1) return null;

  const [matched] = candidates.splice(matchIdx, 1);
  if (candidates.length === 0) {
    keyedMap.delete(key);
  }
  return matched;
}

function canReuseUnkeyedNode(curNode: Node, nextNode: Node): boolean {
  if (curNode.nodeType !== nextNode.nodeType) return false;
  if (curNode.nodeType === ELEMENT_NODE) {
    return (
      getNodeKey(curNode) === null &&
      isSameElementKind(curNode as Element, nextNode as Element)
    );
  }
  return curNode.nodeType === TEXT_NODE || curNode.nodeType === COMMENT_NODE;
}

export function morphChildren(
  curParent: ParentNode & Node,
  nextParent: ParentNode & Node,
): void {
  const keyedExisting = new Map<string, Element[]>();
  for (const child of Array.from(curParent.childNodes)) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const key = getNodeKey(child);
    if (key === null) continue;
    const list = keyedExisting.get(key);
    if (list) {
      list.push(child as Element);
    } else {
      keyedExisting.set(key, [child as Element]);
    }
  }

  const nextChildren = Array.from(nextParent.childNodes);
  let curChild: Node | null = curParent.firstChild;

  for (const nextChild of nextChildren) {
    const nextKey = getNodeKey(nextChild);

    if (nextKey !== null && nextChild.nodeType === ELEMENT_NODE) {
      const matched = claimKeyedElement(
        keyedExisting,
        nextKey,
        nextChild as Element,
      );
      if (matched) {
        if (matched === curChild) {
          curChild = matched.nextSibling;
        } else {
          moveOrInsertNode(curParent, matched, curChild);
        }
        morphElement(matched, nextChild as Element);
        continue;
      }

      curParent.insertBefore(nextChild, curChild);
      continue;
    }

    if (curChild && canReuseUnkeyedNode(curChild, nextChild)) {
      const matchedCur = curChild;
      curChild = matchedCur.nextSibling;

      if (matchedCur.nodeType === ELEMENT_NODE) {
        morphElement(matchedCur as Element, nextChild as Element);
      } else if (matchedCur.nodeValue !== nextChild.nodeValue) {
        matchedCur.nodeValue = nextChild.nodeValue;
      }
      continue;
    }

    curParent.insertBefore(nextChild, curChild);
  }

  while (curChild) {
    const next = curChild.nextSibling;
    curParent.removeChild(curChild);
    curChild = next;
  }
}

export function patchHtml(container: Element, html: string): void {
  const ownerDoc = container.ownerDocument ?? document;
  const fragment = parseHtmlFragment(html, ownerDoc);
  morphChildren(container, fragment);
  if (isHtmlElementTag(container, "SELECT")) {
    syncSelectValue(container as HTMLSelectElement, container);
  }
}
