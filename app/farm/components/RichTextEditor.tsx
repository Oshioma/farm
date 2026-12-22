"use client";

import { useEffect, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { Bold, Italic, Underline, List, ListOrdered, RemoveFormatting, ImagePlus, Check, X, ArrowUp, ArrowDown, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { PhotoError, uploadSopPhoto } from "@/lib/photoUpload";
import {
  TONE_LABELS, breakPhotoRows, clearPhotoRows, createPhoto, editorHtml, insertPhoto, listPhotos, movePhoto, newStepAfterPhotos,
  photoCaption, photoMoves, photoTone, prepareEditor, setPhotoCaption, setPhotoTone,
} from "@/lib/sopPhotos";
import type { PhotoTone } from "@/lib/sopPhotos";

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

/* Only photos uploaded to this app's own storage are shown. */
const PHOTO_URL_START = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/`;

/* HTML that is safe to render: formatted SOPs are cleaned, plain ones keep their line breaks.
   `t` puts the "Like this" / "Not like this" labels in the reader's language. */
export function richTextHtml(text: string, t: (key: string) => string = (key) => key): string {
  if (!isRichText(text)) return escapeHtml(text).replace(/\n/g, "<br>");
  /* DOMPurify needs a browser; on the server show the words without formatting. */
  if (typeof DOMPurify.sanitize !== "function") return escapeHtml(richTextPlain(text));
  const clean = DOMPurify.sanitize(text, {
    ALLOWED_TAGS: ["b", "strong", "i", "em", "u", "font", "span", "p", "div", "br", "ul", "ol", "li", "h1", "h2", "h3", "figure", "figcaption", "img"],
    ALLOWED_ATTR: ["style", "color", "size", "src", "alt", "data-tone"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if (!clean) return "";
  clean.querySelectorAll("img").forEach((img) => {
    if (!img.closest("figure") || !img.src.startsWith(PHOTO_URL_START)) img.remove();
    else img.removeAttribute("style");
  });
  clean.querySelectorAll("figure").forEach((photo) => {
    if (!photo.querySelector("img")) {
      photo.replaceWith(...photo.childNodes);
      return;
    }
    photo.removeAttribute("style");
    const tone = photoTone(photo);
    if (tone !== "plain") photo.dataset.label = t(TONE_LABELS[tone]);
  });
  breakPhotoRows(clean);
  const holder = document.createElement("div");
  holder.append(clean);
  return holder.innerHTML;
}

/* Plain text of a description, for search. */
export function richTextPlain(text: string): string {
  if (!isRichText(text)) return text;
  return text.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");
}

/* Empty-looking editor HTML ("<br>", "<div><br></div>") counts as no description; a photo is content. */
export function richTextIsEmpty(text: string): boolean {
  if (/<img\b/i.test(text)) return false;
  return !richTextPlain(text).replace(/&[a-z]+;/g, "").trim();
}

/* Shared look for rendered SOP text, so lists and sizes show in both editor and viewer. */
export const richTextClass =
  "rich-text break-words [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:text-xl [&_h2]:font-bold [&_h3]:text-lg [&_h3]:font-semibold";

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  /** The farm photos are uploaded for. */
  farmId: string;
  /** Told when a photo starts and stops uploading, so the form can hold off saving. */
  onUploadingChange?: (uploading: boolean) => void;
};

type PhotoRow = { el: HTMLElement; url: string; tone: PhotoTone; caption: string; up: boolean; down: boolean };

export function RichTextEditor({ value, onChange, placeholder, farmId, onUploadingChange }: Props) {
  const t = useT();
  const [photos, setPhotos] = useState<PhotoRow[]>([]);
  const [uploading, setUploading] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const pickedTone = useRef<PhotoTone>("plain");
  /* The HTML last handed to the form: when it comes back as `value`, the editor already shows it. */
  const lastSent = useRef<string | null>(null);
  /* The form's current onChange, for an upload that finishes after more typing. */
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  const ref = useRef<HTMLDivElement>(null);
  /* The last selection inside the editor, so the size menu can still format it after taking focus. */
  const savedRange = useRef<Range | null>(null);

  /* Only write into the editor when the value changed from outside (load,
     restored draft, reset), so typing never loses the cursor position. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!value) {
      if (el.innerHTML) el.innerHTML = "";
    } else if (value !== lastSent.current) {
      el.innerHTML = richTextHtml(value);
    }
    lastSent.current = value;
    prepareEditor(el, t);
    readPhotos(el);
  }, [value, t]);

  function readPhotos(el: HTMLElement) {
    const rows = listPhotos(el).map((photo) => ({
      el: photo,
      url: photo.querySelector("img")?.src ?? "",
      tone: photoTone(photo),
      caption: photoCaption(photo),
      ...photoMoves(el, photo),
    }));
    setPhotos((prev) => (rows.length || prev.length ? rows : prev));
  }

  function emit() {
    const el = ref.current;
    if (!el) return;
    const html = editorHtml(el);
    lastSent.current = richTextIsEmpty(html) ? "" : html;
    readPhotos(el);
    onChangeRef.current(lastSent.current);
  }

  function changePhoto(change: (el: HTMLElement) => void) {
    const el = ref.current;
    if (!el) return;
    clearPhotoRows(el);
    change(el);
    prepareEditor(el, t);
    emit();
  }

  function pickPhoto(tone: PhotoTone) {
    pickedTone.current = tone;
    fileInput.current?.click();
  }

  async function addPhoto(file: File, tone: PhotoTone) {
    const el = ref.current;
    if (!el || uploading) return;
    /* A live range: it stays on its line while the photo uploads, even if more is typed. */
    const at = savedRange.current?.cloneRange() ?? null;
    setPhotoError("");
    setUploading(true);
    onUploadingChange?.(true);
    try {
      const url = await uploadSopPhoto(farmId, file);
      /* The form was closed or switched to another document meanwhile. */
      if (ref.current !== el) return;
      changePhoto(() => insertPhoto(el, createPhoto(url, tone), at));
    } catch (err) {
      setPhotoError(err instanceof PhotoError ? t(err.message) : t("Photo didn't upload. Please try again."));
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const html = e.clipboardData.getData("text/html");
    const image = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
    if (image && !e.clipboardData.getData("text/plain").trim()) {
      e.preventDefault();
      saveSelection();
      addPhoto(image, "plain");
    } else if (/<img\b/i.test(html)) {
      /* Pictures from other sites can't be kept, so leave them out now rather than after saving. */
      e.preventDefault();
      document.execCommand("insertHTML", false, richTextHtml(html));
      changePhoto(() => {});
    }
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

  const photoBtn = "inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white px-2.5 text-xs font-medium transition disabled:opacity-50";
  const rowBtn = "flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-30";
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
        <div className="flex w-full flex-wrap items-center gap-1.5 pt-1">
          <button type="button" disabled={uploading} onMouseDown={(e) => e.preventDefault()} onClick={() => pickPhoto("plain")} className={`${photoBtn} border-zinc-300 text-zinc-700 hover:bg-zinc-100`}><ImagePlus size={14} />{t("Add photo")}</button>
          <button type="button" disabled={uploading} onMouseDown={(e) => e.preventDefault()} onClick={() => pickPhoto("good")} className={`${photoBtn} border-emerald-300 text-emerald-700 hover:bg-emerald-50`}><Check size={14} />{t("Like this")}</button>
          <button type="button" disabled={uploading} onMouseDown={(e) => e.preventDefault()} onClick={() => pickPhoto("bad")} className={`${photoBtn} border-rose-300 text-rose-700 hover:bg-rose-50`}><X size={14} />{t("Not like this")}</button>
          <span className="text-[11px] text-zinc-500" role="status">{uploading ? t("Uploading photo…") : t("Photos go under the line you are typing on.")}</span>
        </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) addPhoto(file, pickedTone.current);
        }}
      />
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-placeholder={placeholder}
        onInput={() => { saveSelection(); emit(); }}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && ref.current && newStepAfterPhotos(ref.current)) {
            e.preventDefault();
            saveSelection();
            emit();
          }
        }}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onTouchEnd={saveSelection}
        onBlur={emit}
        className={`min-h-[200px] px-4 py-3 text-sm leading-relaxed outline-none empty:before:pointer-events-none empty:before:text-zinc-400 empty:before:content-[attr(data-placeholder)] ${richTextClass}`}
      />
      {photoError && <p role="alert" className="border-t border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">{photoError}</p>}
      {photos.length > 0 && (
        <ul className="space-y-2 border-t border-zinc-200 p-3">
          {photos.map((p, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
              <select
                aria-label={t("Photo type")}
                value={p.tone}
                onChange={(e) => changePhoto(() => setPhotoTone(p.el, e.target.value as PhotoTone))}
                className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none"
              >
                {(Object.keys(TONE_LABELS) as PhotoTone[]).map((tone) => <option key={tone} value={tone}>{t(TONE_LABELS[tone])}</option>)}
              </select>
              <input
                value={p.caption}
                onChange={(e) => changePhoto(() => setPhotoCaption(p.el, e.target.value))}
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                placeholder={t("Caption (optional)")}
                aria-label={t("Caption (optional)")}
                className="h-8 min-w-0 flex-1 basis-40 rounded-lg border border-zinc-200 px-2 text-xs outline-none focus:border-zinc-900"
              />
              <div className="flex gap-1">
                <button type="button" disabled={!p.up} title={t("Move photo up")} aria-label={t("Move photo up")} onClick={() => changePhoto((el) => movePhoto(el, p.el, -1))} className={rowBtn}><ArrowUp size={14} /></button>
                <button type="button" disabled={!p.down} title={t("Move photo down")} aria-label={t("Move photo down")} onClick={() => changePhoto((el) => movePhoto(el, p.el, 1))} className={rowBtn}><ArrowDown size={14} /></button>
                <button type="button" title={t("Remove photo")} aria-label={t("Remove photo")} onClick={() => changePhoto(() => p.el.remove())} className={`${rowBtn} text-rose-600`}><Trash2 size={14} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
