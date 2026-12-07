"use client";

import { useState, useEffect } from "react";
import type { Zone, Crop } from "@/lib/farm";
import { estimatedKg, isCountedCrop } from "@/lib/harvest";
import { useT } from "@/lib/i18n";
import { useFormDraft } from "@/hooks/useFormDraft";
import { HarvestSplitFields, blankSplitFields, splitIsOver } from "@/app/farm/components/HarvestSplitFields";
import type { SplitFields } from "@/app/farm/components/HarvestSplitFields";

export type HarvestUnitMode = "units" | "kg";

export type HarvestFormData = {
  crop_id: string;
  zone_id: string;
  harvest_date: string;
  /** How the farmer is recording this harvest — a count or a weight. */
  unit_mode: HarvestUnitMode;
  /** Pieces picked; used when unit_mode is "units". */
  quantity_units: string;
  /** Kilos; required for "kg", optional alongside a count. */
  quantity_kg: string;
  /** Average weight of one piece; turns a count into an estimated weight. */
  kg_per_unit: string;
  quality: string;
  notes: string;
  /** Kilos that went to each destination (EH, ORG); blank means none. */
  split: SplitFields;
};

/** One crop on the form; the harvest date is shared by every line. */
export type HarvestLine = Omit<HarvestFormData, "harvest_date">;

type MultiHarvestForm = {
  harvest_date: string;
  lines: HarvestLine[];
};

const blankLine: HarvestLine = {
  crop_id: "",
  zone_id: "",
  unit_mode: "kg",
  quantity_units: "",
  quantity_kg: "",
  kg_per_unit: "",
  quality: "standard",
  notes: "",
  split: blankSplitFields,
};

const blank: MultiHarvestForm = { harvest_date: "", lines: [blankLine] };

/* Counted crops (mangoes, watermelons) start on a count; everything else on kilos. */
function modeFor(crop: Crop | null | undefined): HarvestUnitMode {
  return isCountedCrop(crop?.crop_name) ? "units" : "kg";
}

function perPieceFor(crop: Crop | null | undefined): string {
  return crop?.kg_per_unit ? String(crop.kg_per_unit) : "";
}

/* A crop that cannot be counted is always recorded in kilos, whatever mode
   was left over from a previously selected crop. */
function cleanLine(line: HarvestLine, crops: Crop[]): HarvestLine {
  const crop = crops.find((c) => c.id === line.crop_id);
  return isCountedCrop(crop?.crop_name) ? line : { ...line, unit_mode: "kg", quantity_units: "", kg_per_unit: "" };
}

/* The weight a line's EH / ORG shares are split from: weighed, else estimated from the count. */
function lineWeights(line: HarvestLine, crops: Crop[]) {
  const crop = crops.find((c) => c.id === line.crop_id) ?? null;
  const counting = isCountedCrop(crop?.crop_name) && line.unit_mode === "units";
  const estimate = counting && !line.quantity_kg.trim() ? estimatedKg(line.quantity_units, line.kg_per_unit) : null;
  const typedKg = line.quantity_kg.trim() ? Number(line.quantity_kg) : null;
  const totalKg = typedKg !== null && Number.isFinite(typedKg) && typedKg > 0 ? typedKg : estimate;
  return { crop, counting, estimate, typedKg, totalKg, over: splitIsOver(totalKg, line.split ?? blankSplitFields) };
}

type Props = {
  zones: Zone[];
  crops: Crop[];
  defaultCropId: string;
  defaultZoneId: string;
  /**
   * Saves the harvests in order and says how many went in. On a part save the
   * saved lines are dropped from the form so only the rest are retried.
   */
  onSubmit: (items: HarvestFormData[]) => Promise<{ saved: number }>;
  /* Where to keep the unsaved draft, e.g. "harvest-new:<farmId>". */
  draftKey?: string;
  /* Shown next to the submit button, e.g. to close the form. */
  onCancel?: () => void;
};

export function HarvestForm({ zones, crops, defaultCropId, defaultZoneId, onSubmit, draftKey, onCancel }: Props) {
  const t = useT();
  const [form, setForm, clearDraft] = useFormDraft<MultiHarvestForm>(draftKey ?? null, blank);
  const [saving, setSaving] = useState(false);
  /* Drafts saved before lines existed have no list; start from one blank line. */
  const lines = Array.isArray(form.lines) && form.lines.length > 0 ? form.lines : [blankLine];

  useEffect(() => {
    if (defaultCropId) {
      setForm((prev) => {
        const first = prev.lines?.[0] ?? blankLine;
        if (first.crop_id) return prev;
        const crop = crops.find((c) => c.id === defaultCropId);
        return {
          ...prev,
          lines: [
            { ...first, crop_id: defaultCropId, zone_id: defaultZoneId, unit_mode: modeFor(crop), kg_per_unit: perPieceFor(crop) },
            ...(prev.lines ?? []).slice(1),
          ],
        };
      });
    }
  }, [defaultCropId, defaultZoneId, crops]);

  function updateLine(index: number, patch: Partial<HarvestLine> | ((line: HarvestLine) => Partial<HarvestLine>)) {
    setForm((prev) => {
      const list = Array.isArray(prev.lines) && prev.lines.length > 0 ? prev.lines : [blankLine];
      return {
        ...prev,
        lines: list.map((l, i) => (i === index ? { ...l, ...(typeof patch === "function" ? patch(l) : patch) } : l)),
      };
    });
  }

  function addLine() {
    setForm((prev) => ({ ...prev, lines: [...lines, { ...blankLine }] }));
  }

  function removeLine(index: number) {
    setForm((prev) => ({ ...prev, lines: lines.filter((_, i) => i !== index) }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const items = lines.map((l) => ({ ...cleanLine(l, crops), harvest_date: form.harvest_date }));
    const { saved } = await onSubmit(items);
    setSaving(false);
    if (saved >= items.length) {
      clearDraft();
      setForm(blank);
    } else if (saved > 0) {
      setForm((prev) => ({ ...prev, lines: lines.slice(saved) }));
    }
  }

  const anyOver = lines.some((l) => lineWeights(l, crops).over);
  const missingCrop = lines.some((l) => !l.crop_id);

  const inputClass =
    "w-full rounded-2xl border border-zinc-300 bg-white px-4 py-3 outline-none focus:border-zinc-900";

  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
      <div className="mb-5">
        <h2 className="text-xl font-semibold">{t("Log harvest")}</h2>
        <p className="mt-1 text-sm text-zinc-500">
          {t("Record actual yield and push the crop into real production data.")}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-2 block text-sm font-medium">{t("Harvest date")}</label>
          <input
            type="date"
            value={form.harvest_date}
            onChange={(e) => setForm((prev) => ({ ...prev, harvest_date: e.target.value }))}
            className={inputClass}
            required
          />
        </div>

        {lines.map((line, i) => (
          <HarvestLineFields
            key={i}
            index={i}
            showHeader={lines.length > 1}
            line={line}
            crops={crops}
            zones={zones}
            onChange={(patch) => updateLine(i, patch)}
            onRemove={lines.length > 1 ? () => removeLine(i) : undefined}
          />
        ))}

        <button
          type="button"
          onClick={addLine}
          className="w-full rounded-2xl border border-dashed border-zinc-300 px-4 py-3 text-sm font-medium text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
        >
          {t("+ Add another crop")}
        </button>

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={saving || missingCrop || anyOver}
            className="rounded-2xl bg-zinc-900 px-5 py-3 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving
              ? t("Logging harvest...")
              : lines.length > 1
                ? t("Log {n} harvests", { n: lines.length })
                : t("Log harvest")}
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-2xl border border-zinc-300 px-5 py-3 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
            >
              {t("Cancel")}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/* Everything about one crop's harvest: crop, bed, amount, quality, where it went and notes. */
function HarvestLineFields({
  index,
  showHeader,
  line,
  crops,
  zones,
  onChange,
  onRemove,
}: {
  index: number;
  showHeader: boolean;
  line: HarvestLine;
  crops: Crop[];
  zones: Zone[];
  onChange: (patch: Partial<HarvestLine> | ((line: HarvestLine) => Partial<HarvestLine>)) => void;
  onRemove?: () => void;
}) {
  const t = useT();
  const { crop: selectedCrop, counting, estimate, typedKg, totalKg } = lineWeights(line, crops);
  const canCount = isCountedCrop(selectedCrop?.crop_name);
  const split = line.split ?? blankSplitFields;

  function stepCount(delta: number) {
    onChange((l) => {
      const current = Math.max(0, Math.floor(Number(l.quantity_units) || 0));
      const next = Math.max(0, current + delta);
      return { quantity_units: next ? String(next) : "" };
    });
  }

  const inputClass =
    "w-full rounded-2xl border border-zinc-300 bg-white px-4 py-3 outline-none focus:border-zinc-900";
  const toggleClass = (active: boolean) =>
    `flex-1 rounded-xl px-4 py-2.5 text-sm font-medium transition ${
      active ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-600 hover:text-zinc-900"
    }`;

  return (
    <div className={showHeader ? "space-y-4 rounded-2xl border border-zinc-200 bg-zinc-50/60 p-4" : "space-y-4"}>
      {showHeader && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-900">
            {t("Crop {n}", { n: index + 1 })}
            {selectedCrop ? <span className="font-normal text-zinc-500"> · {selectedCrop.crop_name}</span> : null}
          </span>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-500 transition hover:bg-zinc-100"
            >
              {t("Remove")}
            </button>
          )}
        </div>
      )}

      <div>
        <label className="mb-2 block text-sm font-medium">{t("Crop")}</label>
        <select
          value={line.crop_id}
          onChange={(e) => {
            const selected = crops.find((c) => c.id === e.target.value) ?? null;
            onChange({
              crop_id: e.target.value,
              zone_id: selected?.zone_id ?? "",
              unit_mode: modeFor(selected),
              quantity_units: "",
              quantity_kg: "",
              kg_per_unit: perPieceFor(selected),
            });
          }}
          className={inputClass}
          required
        >
          <option value="">{t("Select crop")}</option>
          {crops.map((crop) => (
            <option key={crop.id} value={crop.id}>
              {crop.crop_name}
              {crop.variety ? ` · ${crop.variety}` : ""}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className="mb-2 block text-sm font-medium">{t("Bed")}</label>
        <select value={line.zone_id} onChange={(e) => onChange({ zone_id: e.target.value })} className={inputClass}>
          <option value="">{t("No bed")}</option>
          {zones.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.name}
            </option>
          ))}
        </select>
      </div>

      {canCount && (
        <div>
          <label className="mb-2 block text-sm font-medium">{t("Record by")}</label>
          <div className="flex gap-1 rounded-2xl bg-zinc-100 p-1">
            <button
              type="button"
              onClick={() => onChange({ unit_mode: "units" })}
              className={toggleClass(line.unit_mode === "units")}
              aria-pressed={line.unit_mode === "units"}
            >
              {t("Count (pieces)")}
            </button>
            <button
              type="button"
              onClick={() => onChange({ unit_mode: "kg" })}
              className={toggleClass(line.unit_mode === "kg")}
              aria-pressed={line.unit_mode === "kg"}
            >
              {t("Weight (kg)")}
            </button>
          </div>
        </div>
      )}

      {counting ? (
        <>
          <div>
            <label className="mb-2 block text-sm font-medium">{t("How many picked?")}</label>
            <div className="flex items-stretch gap-2">
              <button
                type="button"
                onClick={() => stepCount(-1)}
                className="w-14 rounded-2xl border border-zinc-300 bg-white text-2xl font-semibold text-zinc-700 hover:bg-zinc-50"
                aria-label={t("One less")}
              >
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                min="1"
                value={line.quantity_units}
                onChange={(e) => onChange({ quantity_units: e.target.value })}
                className={`${inputClass} text-center text-lg font-semibold`}
                placeholder="0"
                required
              />
              <button
                type="button"
                onClick={() => stepCount(1)}
                className="w-14 rounded-2xl border border-zinc-300 bg-white text-2xl font-semibold text-zinc-700 hover:bg-zinc-50"
                aria-label={t("One more")}
              >
                +
              </button>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {[5, 10, 50].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => stepCount(n)}
                  className="rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
                >
                  +{n}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-2 block text-sm font-medium">
              {t("Total weight (kg)")} <span className="font-normal text-zinc-400">{t("(optional)")}</span>
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={line.quantity_kg}
              onChange={(e) => onChange({ quantity_kg: e.target.value })}
              className={inputClass}
              placeholder={estimate !== null ? t("≈ {kg} kg estimated", { kg: estimate }) : t("Leave blank if not weighed")}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-zinc-600">
              <span>{t("One piece weighs about")}</span>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={line.kg_per_unit}
                onChange={(e) => onChange({ kg_per_unit: e.target.value })}
                className="w-24 rounded-xl border border-zinc-300 bg-white px-3 py-1.5 text-center outline-none focus:border-zinc-900"
                placeholder={/melon|tikiti/i.test(selectedCrop?.crop_name ?? "") ? "5" : "0.3"}
                aria-label={t("Average weight of one piece (kg)")}
              />
              <span>{t("kg")}</span>
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              {estimate !== null
                ? t("No scale? We'll save ≈ {kg} kg as an estimate.", { kg: estimate })
                : t("Set this once and the weight is estimated from the count next time.")}
            </p>
          </div>
        </>
      ) : (
        <div>
          <label className="mb-2 block text-sm font-medium">{t("Quantity (kg)")}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={line.quantity_kg}
            onChange={(e) => onChange({ quantity_kg: e.target.value })}
            className={inputClass}
            placeholder="120"
            required
          />
        </div>
      )}

      <div>
        <label className="mb-2 block text-sm font-medium">{t("Quality")}</label>
        <select value={line.quality} onChange={(e) => onChange({ quality: e.target.value })} className={inputClass}>
          <option value="premium">{t("premium")}</option>
          <option value="standard">{t("standard")}</option>
          <option value="lower_grade">{t("lower_grade")}</option>
          <option value="mixed">{t("mixed")}</option>
        </select>
      </div>

      {totalKg !== null && totalKg > 0 ? (
        <HarvestSplitFields
          totalKg={totalKg}
          estimated={estimate !== null && typedKg === null}
          value={split}
          onChange={(next) => onChange({ split: next })}
        />
      ) : (
        <p className="text-xs text-zinc-500">{t("Enter the weight to say where this harvest went (EH or ORG).")}</p>
      )}

      <div>
        <label className="mb-2 block text-sm font-medium">{t("Notes")}</label>
        <textarea
          value={line.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          className="min-h-[80px] w-full rounded-2xl border border-zinc-300 bg-white px-4 py-3 outline-none focus:border-zinc-900"
          placeholder={t("Any notes on quality, weather, or batch.")}
        />
      </div>
    </div>
  );
}
