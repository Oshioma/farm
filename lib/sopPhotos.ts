/* Photos inside an SOP's formatted text.

   A photo is saved in the text itself, where it was put between the steps:

     <figure data-tone="good"><img src="…" alt="…"><figcaption>…</figcaption></figure>

   data-tone is "good" (Like this), "bad" (Not like this) or missing (a plain
   photo). A good and a bad photo next to each other show side by side.
   Everything here works on the live DOM of the editor. */

export type PhotoTone = "plain" | "good" | "bad";

export const TONE_LABELS: Record<PhotoTone, string> = {
  plain: "Photo",
  good: "Like this",
  bad: "Not like this",
};

const BLOCKS = "figure, ol, ul, li, div, p, h1, h2, h3";

/* One line of the text, or one photo, in reading order. */
type Item = { first: Node; last: Node; photo: HTMLElement | null };

const isElement = (n: Node): n is HTMLElement => n.nodeType === Node.ELEMENT_NODE;
const isBlock = (n: Node) => isElement(n) && (n.matches(BLOCKS) || !!n.querySelector(BLOCKS));

/* Splits the editor into lines and photos, looking inside lists and wrappers. */
function readItems(container: Node): Item[] {
  const items: Item[] = [];
  let run: Node[] = [];
  const endRun = () => {
    if (run.some((n) => n.nodeName === "BR" || n.textContent?.trim())) {
      items.push({ first: run[0], last: run[run.length - 1], photo: null });
    }
    run = [];
  };
  container.childNodes.forEach((node) => {
    if (isBlock(node)) {
      endRun();
      const el = node as HTMLElement;
      if (el.matches("figure")) items.push({ first: el, last: el, photo: el });
      else if (el.matches("ol, ul, li") || el.querySelector(BLOCKS)) items.push(...readItems(el));
      else items.push({ first: el, last: el, photo: null });
    } else {
      run.push(node);
      if (node.nodeName === "BR") endRun();
    }
  });
  endRun();
  return items;
}

function itemText(item: Item): string {
  let text = "";
  for (let n: Node | null = item.first; n; n = n.nextSibling) {
    text += n.textContent ?? "";
    if (n === item.last) break;
  }
  return text.trim();
}

function itemHolds(item: Item, target: Node): boolean {
  for (let n: Node | null = item.first; n; n = n.nextSibling) {
    if (n === target || n.contains(target) || target.contains(n)) return true;
    if (n === item.last) break;
  }
  return false;
}

/* The line the cursor is on. */
function itemAt(items: Item[], range: Range): number {
  let node: Node = range.endContainer;
  if (isElement(node) && node.childNodes.length) {
    node = node.childNodes[Math.min(range.endOffset, node.childNodes.length - 1)];
  }
  return items.findIndex((item) => itemHolds(item, node));
}

export function listPhotos(editor: HTMLElement): HTMLElement[] {
  return Array.from(editor.querySelectorAll<HTMLElement>("figure"));
}

export function photoTone(photo: HTMLElement): PhotoTone {
  const tone = photo.dataset.tone;
  return tone === "good" || tone === "bad" ? tone : "plain";
}

export function photoCaption(photo: HTMLElement): string {
  return photo.querySelector("figcaption")?.textContent ?? "";
}

export function setPhotoTone(photo: HTMLElement, tone: PhotoTone) {
  if (tone === "plain") delete photo.dataset.tone;
  else photo.dataset.tone = tone;
}

export function setPhotoCaption(photo: HTMLElement, caption: string) {
  let el = photo.querySelector("figcaption");
  if (!caption) {
    el?.remove();
  } else {
    if (!el) {
      el = document.createElement("figcaption");
      photo.append(el);
    }
    el.textContent = caption;
  }
  photo.querySelector("img")?.setAttribute("alt", caption);
}

export function createPhoto(url: string, tone: PhotoTone): HTMLElement {
  const photo = document.createElement("figure");
  const img = document.createElement("img");
  img.src = url;
  img.alt = "";
  photo.append(img);
  setPhotoTone(photo, tone);
  return photo;
}

/** Puts a photo after the line the cursor is on, or at the end without a cursor. */
export function insertPhoto(editor: HTMLElement, photo: HTMLElement, range: Range | null) {
  const items = readItems(editor);
  let at = range && editor.contains(range.endContainer) ? itemAt(items, range) : -1;
  if (at < 0) at = items.length - 1;
  if (at < 0) {
    editor.append(photo);
    return;
  }
  const line = items[at];
  /* On an empty line the photo goes above it, so the line stays free to type on. */
  if (!line.photo && !itemText(line) && !line.first.parentElement?.closest("li")) {
    editor.insertBefore(photo, topLevel(editor, line.first));
    return;
  }
  /* After photos already on this line, so "Like this" then "Not like this" keep that order. */
  while (items[at + 1]?.photo && items[at + 1].first.parentNode === items[at].last.parentNode) at++;
  (items[at].last as ChildNode).after(photo);
}

function topLevel(editor: HTMLElement, node: Node): Node {
  let n = node;
  while (n.parentNode && n.parentNode !== editor) n = n.parentNode;
  return n;
}

/** Moves a photo one step up or down, past a line of text or another photo. */
export function movePhoto(editor: HTMLElement, photo: HTMLElement, dir: -1 | 1) {
  const items = readItems(editor).filter((item) => item.photo || itemText(item));
  const from = items.findIndex((item) => item.photo === photo);
  if (from < 0 || !items[from + dir]) return;
  const after = items[dir === 1 ? from + 1 : from - 2];
  if (after) (after.last as ChildNode).after(photo);
  else editor.prepend(photo);
}

/** Whether there is anything above / below a photo to move it past. */
export function photoMoves(editor: HTMLElement, photo: HTMLElement): { up: boolean; down: boolean } {
  const items = readItems(editor).filter((item) => item.photo || itemText(item));
  const at = items.findIndex((item) => item.photo === photo);
  return { up: at > 0, down: at >= 0 && at < items.length - 1 };
}

/**
 * Enter at the end of a numbered step that has photos under it: the photos
 * stay with their step and a new step opens below. (The browser would carry
 * the photos into the new step.) Returns false when the key isn't ours.
 */
export function newStepAfterPhotos(editor: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return false;
  const caret = sel.getRangeAt(0);
  const holder = isElement(caret.endContainer) ? caret.endContainer : caret.endContainer.parentElement;
  const step = holder?.closest("li");
  if (!step || !editor.contains(step)) return false;
  const rest = document.createRange();
  rest.setStart(caret.endContainer, caret.endOffset);
  rest.setEnd(step, step.childNodes.length);
  const tail = rest.cloneContents();
  const photos = tail.querySelectorAll("figure");
  if (!photos.length) return false;
  photos.forEach((p) => p.remove());
  if (tail.textContent?.trim() || tail.querySelector("li")) return false;
  const next = document.createElement("li");
  next.append(document.createElement("br"));
  step.after(next);
  sel.collapse(next, 0);
  return true;
}

/* "Like this" photos sit in the text so a pair fits side by side. These breaks
   keep a pair on its own row, under the words before it. They are only for
   show: put in when an SOP is displayed and never saved. */
const ROW_BREAK = "data-photo-break";

export function clearPhotoRows(root: ParentNode) {
  root.querySelectorAll(`br[${ROW_BREAK}]`).forEach((br) => br.remove());
}

export function breakPhotoRows(root: ParentNode) {
  clearPhotoRows(root);
  const isWords = (n: Node | null) => !!n && n.nodeName !== "BR" && !isBlock(n);
  const skipBlank = (n: Node | null, dir: "previousSibling" | "nextSibling") => {
    while (n && n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) n = n[dir];
    return n;
  };
  const rowBreak = () => {
    const br = document.createElement("br");
    br.setAttribute(ROW_BREAK, "");
    return br;
  };
  root.querySelectorAll("figure[data-tone]").forEach((photo) => {
    if (isWords(skipBlank(photo.previousSibling, "previousSibling"))) photo.before(rowBreak());
    if (isWords(skipBlank(photo.nextSibling, "nextSibling"))) photo.after(rowBreak());
  });
}

/** Photos can't be typed into, and there is always a line to type on after the last one. */
export function prepareEditor(editor: HTMLElement, t: (key: string) => string) {
  listPhotos(editor).forEach((photo) => {
    photo.contentEditable = "false";
    const tone = photoTone(photo);
    if (tone === "plain") delete photo.dataset.label;
    else photo.dataset.label = t(TONE_LABELS[tone]);
  });
  breakPhotoRows(editor);
  if (editor.lastElementChild?.matches("figure") && !hasTextAfter(editor.lastElementChild)) {
    const line = document.createElement("div");
    line.append(document.createElement("br"));
    editor.append(line);
  }
}

function hasTextAfter(el: Element): boolean {
  for (let n = el.nextSibling; n; n = n.nextSibling) if (n.textContent?.trim()) return true;
  return false;
}

/** The editor's HTML as it is saved, without the editor-only bits. */
export function editorHtml(editor: HTMLElement): string {
  const copy = editor.cloneNode(true) as HTMLElement;
  clearPhotoRows(copy);
  listPhotos(copy).forEach((photo) => {
    photo.removeAttribute("contenteditable");
    photo.removeAttribute("data-label");
  });
  return copy.innerHTML;
}
