"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { richTextClass, richTextHtml } from "@/app/farm/components/RichTextEditor";

/* A saved SOP or crop guide with its photos. Tap a photo to see it bigger. */
export function RichTextView({ text, className = "" }: { text: string; className?: string }) {
  const t = useT();
  const html = useMemo(() => ({ __html: richTextHtml(text, t) }), [text, t]);
  const [zoom, setZoom] = useState<{ url: string; label: string; tone?: string; caption: string } | null>(null);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setZoom(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  function openPhoto(e: React.MouseEvent) {
    const photo = (e.target as HTMLElement).closest("figure");
    const url = photo?.querySelector("img")?.src;
    if (!photo || !url) return;
    setZoom({
      url,
      label: photo.dataset.label ?? "",
      tone: photo.dataset.tone,
      caption: photo.querySelector("figcaption")?.textContent ?? "",
    });
  }

  return (
    <>
      <div className={`rich-text-view ${richTextClass} ${className}`} onClick={openPhoto} dangerouslySetInnerHTML={html} />
      {zoom && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] flex cursor-zoom-out flex-col items-center justify-center gap-3 bg-black/90 p-4"
          onClick={(e) => { e.stopPropagation(); setZoom(null); }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={zoom.url} alt={zoom.caption || zoom.label || t("Photo")} className="max-h-[80vh] max-w-full rounded-xl object-contain" />
          {zoom.label && (
            <p className={`text-sm font-bold uppercase tracking-wide ${zoom.tone === "bad" ? "text-rose-300" : "text-emerald-300"}`}>{zoom.label}</p>
          )}
          {zoom.caption && <p className="text-center text-sm font-medium text-white">{zoom.caption}</p>}
          <button type="button" aria-label={t("Close")} className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white">
            <X size={20} />
          </button>
        </div>
      )}
    </>
  );
}
