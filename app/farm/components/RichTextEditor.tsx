"use client";

import { useEffect, useRef } from "react";
import DOMPurify from "dompurify";
import { Bold, Italic, Underline, List, ListOrdered, RemoveFormatting } from "lucide-react";
import { useT } from "@/lib/i18n";

/* Text sizes offered in the toolbar, mapped to execCommand's 1–7 scale. */
const SIZES = [
  { label: "Small", value: "2" },
  { label: "Normal", value: "3" },
  { label: "Large", value: "5" },
  { label: "Huge", value: "6" },
];

const COLOURS = ["#18181b", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#2563eb", "#9333ea"];

/* Older SOPs were saved as plain text; anything without a tag is treated as that. */
export function isRichText(text: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(text);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* HTML that is safe to render: formatted SOPs are cleaned, plain ones keep their line breaks. */
export function richTextHtml(text: string): string {
  if (!isRichText(text)) return escapeHtml(text).replace(/\n/g, "<br>");
  /* DOMPurify needs a browser; on the server show the words without formatting. */
  if (typeof DOMPurify.sanitize !== "function") return escapeHtml(richTextPlain(text));
  return DOMPurify.sanitize(text, {
    ALLOWED_TAGS: ["b", "strong", "i", "em", "u", "font", "span", "p", "div", "br", "ul", "ol", "li", "h1", "h2", "h3"],
    ALLOWED_ATTR: ["style", "color", "size"],
  });
}

/* Plain text of a description, for search. */
export function richTextPlain(text: string): string {
  if (!isRichText(text)) return text;
  return text.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");
}

/* Empty-looking editor HTML ("<br>", "<div><br></div>") counts as no description. */
export function richTextIsEmpty(text: string): boolean {
  return !richTextPlain(text).replace(/&[a-z]+;/g, "").trim();
}

/* Shared look for rendered SOP text, so lists and sizes show in both editor and viewer. */
export const richTextClass =
  "break-words [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:text-xl [&_h2]:font-bold [&_h3]:text-lg [&_h3]:font-semibold";

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
};

export function RichTextEditor({ value, onChange, placeholder }: Props) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  /* The last selection inside the editor, so the size menu can still format it after taking focus. */
  const savedRange = useRef<Range | null>(null);

  /* Only write into the editor when the value changed from outside (load,
     restored draft, reset), so typing never loses the cursor position. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const html = value ? richTextHtml(value) : "";
    if (el.innerHTML !== html && el.innerHTML !== value) el.innerHTML = html;
  }, [value]);

  function emit() {
    const el = ref.current;
    if (!el) return;
    onChange(richTextIsEmpty(el.innerHTML) ? "" : el.innerHTML);
  }

  function saveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && ref.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  }

  function run(command: string, arg?: string) {
    ref.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    document.execCommand("styleWithCSS", false, "true");
    document.execCommand(command, false, arg);
    saveSelection();
    emit();
  }

  const btn = "flex h-8 w-8 items-center justify-center rounded-lg text-zinc-700 transition hover:bg-zinc-200";

  return (
    <div className="rounded-2xl border border-zinc-300 focus-within:border-zinc-900">
      <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 bg-zinc-50 px-2 py-1.5 rounded-t-2xl">
        {/* onMouseDown + preventDefault keeps the text selection while a button is clicked */}
        <button type="button" title={t("Bold")} onMouseDown={(e) => { e.preventDefault(); run("bold"); }} className={btn}><Bold size={16} /></button>
        <button type="button" title={t("Italic")} onMouseDown={(e) => { e.preventDefault(); run("italic"); }} className={btn}><Italic size={16} /></button>
        <button type="button" title={t("Underline")} onMouseDown={(e) => { e.preventDefault(); run("underline"); }} className={btn}><Underline size={16} /></button>
        <span className="mx-1 h-5 w-px bg-zinc-300" />
        <select
          title={t("Text size")}
          defaultValue=""
          onChange={(e) => { if (e.target.value) run("fontSize", e.target.value); e.target.value = ""; }}
          className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none"
        >
          <option value="" disabled>{t("Size")}</option>
          {SIZES.map((s) => <option key={s.value} value={s.value}>{t(s.label)}</option>)}
        </select>
        <span className="mx-1 h-5 w-px bg-zinc-300" />
        {COLOURS.map((c) => (
          <button
            key={c}
            type="button"
            title={t("Text colour")}
            onMouseDown={(e) => { e.preventDefault(); run("foreColor", c); }}
            className="h-6 w-6 rounded-full border border-zinc-300 transition hover:scale-110"
            style={{ backgroundColor: c }}
          />
        ))}
        <span className="mx-1 h-5 w-px bg-zinc-300" />
        <button type="button" title={t("Bulleted list")} onMouseDown={(e) => { e.preventDefault(); run("insertUnorderedList"); }} className={btn}><List size={16} /></button>
        <button type="button" title={t("Numbered list")} onMouseDown={(e) => { e.preventDefault(); run("insertOrderedList"); }} className={btn}><ListOrdered size={16} /></button>
        <button type="button" title={t("Clear formatting")} onMouseDown={(e) => { e.preventDefault(); run("removeFormat"); }} className={btn}><RemoveFormatting size={16} /></button>
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-placeholder={placeholder}
        onInput={() => { saveSelection(); emit(); }}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onTouchEnd={saveSelection}
        onBlur={emit}
        className={`min-h-[200px] px-4 py-3 text-sm leading-relaxed outline-none empty:before:pointer-events-none empty:before:text-zinc-400 empty:before:content-[attr(data-placeholder)] ${richTextClass}`}
      />
    </div>
  );
}
