"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase, getCurrentUser } from "@/lib/supabase";
import { getFarms, getCrops } from "@/lib/farm";
import type { Farm, Crop } from "@/lib/farm";
import { downloadCsvFile, toFileSlug } from "@/app/farm/utils";
import { Download, ImagePlus } from "lucide-react";
import { useFarmSelection } from "@/hooks/useFarmSelection";
import { ManagerOnly } from "@/components/ManagerOnly";
import { useT, useLanguage } from "@/lib/i18n";
import { LanguageToggle } from "@/components/LanguageToggle";
import { useFormDraft } from "@/hooks/useFormDraft";

type CsvValue = string | number | boolean | null | undefined;

export default function SettingsPage() {
  const router = useRouter();
  const t = useT();
  const [lang, setLang] = useLanguage();
  const [farms, setFarms] = useState<Farm[]>([]);
  const [activeFarmId, setActiveFarmId] = useState("");
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string | null>(null);

  // Delete farm state
  const [deleteFarmStep, setDeleteFarmStep] = useState<0 | 1 | 2>(0);
  const [deletingFarm, setDeletingFarm] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  /* Your own first name, shown to the farm on tasks instead of your email. */
  const [userId, setUserId] = useState("");
  const [savedName, setSavedName] = useState("");
  const [nameForm, setNameForm, clearNameDraft] = useFormDraft(userId ? `settings-name:${userId}` : null, { name: "" });
  const [savingName, setSavingName] = useState(false);

  useEffect(() => {
    (async () => {
      const user = await getCurrentUser();
      if (!user) return;
      const { data } = await supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
      const name = data?.full_name?.trim() ?? "";
      setSavedName(name);
      // A restored draft (applied once the key is set) wins over the saved name.
      setNameForm((prev) => (prev.name ? prev : { name }));
      setUserId(user.id);
    })();
  }, []);

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    const name = nameForm.name.trim();
    if (!userId || !name) return;
    setSavingName(true);
    setError("");
    setSuccess("");
    const { error: err } = await supabase.from("profiles").update({ full_name: name }).eq("id", userId);
    setSavingName(false);
    if (err) {
      setError(err.message);
      return;
    }
    clearNameDraft();
    setSavedName(name);
    setSuccess(t("Name saved. Your farm now sees {name} on tasks.", { name: name.split(/\s+/)[0] }));
  }

  const activeFarm = farms.find((f) => f.id === activeFarmId);
  /* Public listing: null while unknown, false when the column is missing. */
  const [listed, setListed] = useState<boolean | null>(null);
  const [listingAvailable, setListingAvailable] = useState(true);
  const [listingSlug, setListingSlug] = useState<string | null>(null);
  const [savingListing, setSavingListing] = useState(false);
  const [savingFulfilment, setSavingFulfilment] = useState(false);
  const [savingPractice, setSavingPractice] = useState(false);
  const [savingCoordinates, setSavingCoordinates] = useState(false);
  const [coordinates, setCoordinates] = useState<{ latitude: number | null; longitude: number | null }>({ latitude: null, longitude: null });
  const [practice, setPractice] = useState({
    growingPractice: "unspecified",
    practiceNotes: "",
    certificationBody: "",
    certificationReference: "",
    certificationUrl: "",
    certificationExpiresOn: "",
    certificationVerifiedAt: null as string | null,
  });
  const [fulfilment, setFulfilment] = useState({
    contactPhone: "",
    fulfilmentMethod: "collection",
    collectionInstructions: "",
    deliveryArea: "",
  });
  /* Shop images: the hero at the top of the shopfront, and a photo per crop. */
  const [heroUrl, setHeroUrl] = useState<string | null>(null);
  const [shopCrops, setShopCrops] = useState<Crop[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  useFarmSelection({ farms, activeFarmId, setActiveFarmId });

  useEffect(() => {
    (async () => {
      try {
        const f = await getFarms();
        setFarms(f);
      } catch (err) {
        setError(err instanceof Error ? err.message : t("Failed to load farms"));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Get user role
  useEffect(() => {
    if (!activeFarmId) return;
    let cancelled = false;
    (async () => {
      const user = await getCurrentUser();
      if (!user || cancelled) return;
      const { data: membership } = await supabase
        .from("farm_members")
        .select("role_on_farm")
        .eq("farm_id", activeFarmId)
        .eq("profile_id", user.id)
        .single();
      if (cancelled) return;
      setUserRole(membership?.role_on_farm ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeFarmId]);

  async function handleDeleteFarm() {
    if (!activeFarm) return;
    setDeletingFarm(true);
    try {
      const { error: err } = await supabase
        .from("farms")
        .update({ is_active: false })
        .eq("id", activeFarm.id);
      if (err) throw err;
      setDeleteFarmStep(0);
      setDeletingFarm(false);
      localStorage.removeItem("activeFarmId");
      router.push("/farm");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete farm"));
      setDeletingFarm(false);
    }
  }

  async function handleExportFarmData() {
    if (!activeFarmId || !activeFarm) return;
    setExporting(true);
    setError("");
    setSuccess("");
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const farmSlug = toFileSlug(activeFarm.name, "farm");

      const exportDefs: Array<{
        table: string;
        fields: string[];
      }> = [
        {
          table: "tasks",
          fields: ["title", "description", "status", "priority", "goal_timeframe", "due_date", "due_time", "assigned_to", "created_at"],
        },
        {
          table: "harvests",
          fields: ["harvest_date", "crop_id", "zone_id", "quantity_kg", "quality", "notes", "created_at"],
        },
        {
          table: "work_hours",
          fields: ["date", "worker_name", "hours", "role", "notes", "created_at"],
        },
        {
          table: "seedlings",
          fields: ["type", "date", "plant", "variety", "quantity", "germination", "germination_date", "healthy_seedlings", "successional_sowing", "yields", "row_location", "notes", "created_at"],
        },
        {
          table: "seed_collection",
          fields: ["plant", "distance", "notes", "notes2", "created_at"],
        },
        {
          table: "expenses",
          fields: ["category", "amount", "vendor_name", "expense_date", "notes", "created_at"],
        },
        {
          table: "sales",
          fields: ["sale_date", "buyer_name", "crop_id", "quantity_kg", "price_per_kg", "total_amount", "notes", "created_at"],
        },
        {
          table: "pest_logs",
          fields: ["logged_date", "pest_name", "severity", "description", "action_taken", "crop_id", "zone_id", "created_at"],
        },
        {
          table: "compost",
          fields: ["date", "compost_type", "ready_to_use_date", "materials_used", "place", "zone_id", "notes", "created_at"],
        },
        {
          table: "fertilisations",
          fields: ["date", "fertiliser", "ready_to_use", "bin_colour", "plants", "zone_id", "notes", "created_at"],
        },
        {
          table: "mulch",
          fields: ["date", "mulch_type", "source", "zone_id", "notes", "created_at"],
        },
      ];

      const headers = ["table", ...Array.from(new Set(exportDefs.flatMap((def) => def.fields)))];
      const allRows: CsvValue[][] = [];

      for (const def of exportDefs) {
        const { data, error: fetchError } = await supabase
          .from(def.table)
          .select(def.fields.join(","))
          .eq("farm_id", activeFarmId);
        if (fetchError) throw fetchError;
        const typedRows: Array<Record<string, CsvValue>> = Array.isArray(data)
          ? (data as unknown as Array<Record<string, CsvValue>>)
          : [];

        for (const row of typedRows) {
          const rowByField: Record<string, CsvValue> = {};
          for (const field of def.fields) rowByField[field] = row[field];
          allRows.push([def.table, ...headers.slice(1).map((field) => rowByField[field])]);
        }
      }

      if (allRows.length === 0) {
        setSuccess(t("No farm data found to export."));
      } else {
        downloadCsvFile(`${farmSlug}-farm-data-all-${stamp}.csv`, headers, allRows);
        setSuccess(t("Export complete. Downloaded 1 CSV file with {n} rows.", { n: allRows.length }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to export data"));
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    if (!activeFarmId) return;
    let cancelled = false;
    fetch(`/api/farm/market-listing?farm_id=${activeFarmId}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setListed(!!data.listed);
        setListingAvailable(data.available !== false);
        setListingSlug(data.slug ?? null);
        setHeroUrl(data.heroUrl ?? null);
        setCoordinates({ latitude: data.latitude ?? null, longitude: data.longitude ?? null });
        setPractice({
          growingPractice: data.growingPractice ?? "unspecified",
          practiceNotes: data.practiceNotes ?? "",
          certificationBody: data.certificationBody ?? "",
          certificationReference: data.certificationReference ?? "",
          certificationUrl: data.certificationUrl ?? "",
          certificationExpiresOn: data.certificationExpiresOn ?? "",
          certificationVerifiedAt: data.certificationVerifiedAt ?? null,
        });
        setFulfilment({
          contactPhone: data.contactPhone ?? "",
          fulfilmentMethod: data.fulfilmentMethod ?? "collection",
          collectionInstructions: data.collectionInstructions ?? "",
          deliveryArea: data.deliveryArea ?? "",
        });
      })
      .catch(() => { if (!cancelled) setListingAvailable(false); });
    return () => { cancelled = true; };
  }, [activeFarmId]);

  useEffect(() => {
    if (!activeFarmId) return;
    let cancelled = false;
    getCrops(activeFarmId)
      .then((rows) => { if (!cancelled) setShopCrops(rows); })
      .catch(() => { if (!cancelled) setShopCrops([]); });
    return () => { cancelled = true; };
  }, [activeFarmId]);

  /* Same bucket the crops page uses, so photos taken there and here are one set. */
  async function uploadShopImage(file: File): Promise<string> {
    const ext = file.name.split(".").pop() ?? "jpg";
    const path = `${activeFarmId}/${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;
    const { error: uploadError } = await supabase.storage.from("plant-images").upload(path, file);
    if (uploadError) throw uploadError;
    return supabase.storage.from("plant-images").getPublicUrl(path).data.publicUrl;
  }

  async function handleHeroFile(file: File | null) {
    if (!file || !activeFarmId) return;
    try {
      setUploading("hero");
      setError("");
      setSuccess("");
      const url = await uploadShopImage(file);
      const res = await fetch("/api/farm/market-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ farmId: activeFarmId, heroUrl: url }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Could not save the picture"));
      setHeroUrl(url);
      setSuccess(t("Shop picture updated."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not save the picture"));
    } finally {
      setUploading(null);
    }
  }

  async function removeHero() {
    if (!activeFarmId) return;
    try {
      setUploading("hero");
      const res = await fetch("/api/farm/market-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ farmId: activeFarmId, heroUrl: null }),
      });
      if (!res.ok) throw new Error((await res.json()).error || t("Could not remove the picture"));
      setHeroUrl(null);
      setSuccess(t("Shop picture removed."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not remove the picture"));
    } finally {
      setUploading(null);
    }
  }

  async function handleCropFile(cropId: string, file: File | null) {
    if (!file || !activeFarmId) return;
    try {
      setUploading(cropId);
      setError("");
      setSuccess("");
      const url = await uploadShopImage(file);
      /* The shop shows the produce picture, so that is what this sets — the
         plant photo on the crops page is left alone. */
      const { error: updateError } = await supabase.from("crops").update({ produce_image_url: url }).eq("id", cropId);
      if (updateError) throw updateError;
      setShopCrops((prev) => prev.map((c) => (c.id === cropId ? { ...c, produce_image_url: url } : c)));
      setSuccess(t("Produce photo updated."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not save that photo"));
    } finally {
      setUploading(null);
    }
  }

  function captureCoordinates() {
    if (!navigator.geolocation) { setError(t("Location is not available on this device.")); return; }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => setCoordinates({ latitude: coords.latitude, longitude: coords.longitude }),
      () => setError(t("Allow location access to save the farm position."))
    );
  }

  async function saveCoordinates() {
    if (!activeFarmId || coordinates.latitude == null || coordinates.longitude == null) return;
    setSavingCoordinates(true); setError(""); setSuccess("");
    try {
      const res = await fetch("/api/farm/market-listing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ farmId: activeFarmId, ...coordinates }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Could not save location"));
      setSuccess(t("Farm position saved for nearest-farm sorting."));
    } catch (err) { setError(err instanceof Error ? err.message : t("Could not save location")); }
    finally { setSavingCoordinates(false); }
  }

  async function savePractice() {
    if (!activeFarmId) return;
    try {
      setSavingPractice(true);
      setError("");
      setSuccess("");
      const res = await fetch("/api/farm/market-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ farmId: activeFarmId, ...practice }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Could not save growing practices"));
      setPractice((value) => ({ ...value, certificationVerifiedAt: null }));
      setSuccess(t("Growing practice information saved. Certification evidence must be independently verified before a verified badge appears."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not save growing practices"));
    } finally {
      setSavingPractice(false);
    }
  }

  async function saveFulfilment() {
    if (!activeFarmId) return;
    try {
      setSavingFulfilment(true);
      setError("");
      setSuccess("");
      const res = await fetch("/api/farm/market-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ farmId: activeFarmId, ...fulfilment }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Could not save collection and delivery details"));
      setSuccess(t("Buyer collection and delivery details saved."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not save collection and delivery details"));
    } finally {
      setSavingFulfilment(false);
    }
  }

  async function toggleListing(next: boolean) {
    if (!activeFarmId) return;
    try {
      setSavingListing(true);
      setError("");
      setSuccess("");
      const res = await fetch("/api/farm/market-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ farmId: activeFarmId, listed: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Could not change the listing"));
      setListed(next);
      setSuccess(next ? t("This farm is now public.") : t("This farm is no longer public."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not change the listing"));
    } finally {
      setSavingListing(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-zinc-500">{t("Loading…")}</p>
      </div>
    );
  }

  const isManager = userRole === "owner" || userRole === "manager";
  if (activeFarmId && !isManager) {
    return <ManagerOnly title={t("Settings — managers only")} />;
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t("Settings")}</h1>
        <div className="flex items-center gap-3">
          <Link href="/farm" className="text-sm text-zinc-500 hover:text-zinc-700">
            {t("← Back to farm")}
          </Link>
          <LanguageToggle lang={lang} onChange={setLang} />
        </div>
      </div>

      {activeFarm && <p className="mb-6 text-sm text-zinc-500">{t("Farm: {name}", { name: activeFarm.name })}</p>}

      {error && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {success && (
        <div className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
          {success}
        </div>
      )}

      <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">{t("Your name")}</h2>
        <p className="mt-1 text-sm text-zinc-500">{t("Your first name is shown on tasks and in the planner instead of your email.")}</p>
        <form onSubmit={handleSaveName} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 text-sm font-medium text-zinc-700">
            {t("First name")}
            <input
              value={nameForm.name}
              onChange={(e) => setNameForm({ name: e.target.value })}
              placeholder={t("e.g. Elena")}
              autoComplete="given-name"
              className="mt-1.5 block w-full rounded-xl border border-zinc-300 px-3 py-2.5 outline-none focus:border-zinc-900"
            />
          </label>
          <button
            type="submit"
            disabled={savingName || !nameForm.name.trim() || nameForm.name.trim() === savedName}
            className="rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {savingName ? t("Saving…") : t("Save")}
          </button>
        </form>
      </section>

      <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">{t("Growing practices")}</h2>
        <p className="mt-1 text-sm text-zinc-500">{t("Tell buyers how you grow. “Organic practices” is a farmer declaration; Shamba only shows a verified certification badge after the evidence is independently checked.")}</p>
        <div className="mt-5 grid gap-4">
          <label className="text-sm font-medium text-zinc-700">
            {t("Growing approach")}
            <select value={practice.growingPractice} onChange={(event) => setPractice((value) => ({ ...value, growingPractice: event.target.value }))} className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5">
              <option value="unspecified">{t("Not specified")}</option>
              <option value="organic_practices">{t("Uses organic practices")}</option>
              <option value="regenerative">{t("Regenerative practices")}</option>
              <option value="conventional">{t("Conventional farming")}</option>
            </select>
          </label>
          <label className="text-sm font-medium text-zinc-700">
            {t("How you grow")}
            <textarea value={practice.practiceNotes} onChange={(event) => setPractice((value) => ({ ...value, practiceNotes: event.target.value }))} placeholder={t("For example: compost inputs, pest controls, seed sources and what you do not use")} rows={4} className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5" />
          </label>
          <div className="rounded-2xl bg-zinc-50 p-4">
            <h3 className="text-sm font-semibold text-zinc-900">{t("Optional certification evidence")}</h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <input value={practice.certificationBody} onChange={(event) => setPractice((value) => ({ ...value, certificationBody: event.target.value }))} placeholder={t("Certifying organisation")} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm" />
              <input value={practice.certificationReference} onChange={(event) => setPractice((value) => ({ ...value, certificationReference: event.target.value }))} placeholder={t("Certificate reference")} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm" />
              <input type="url" value={practice.certificationUrl} onChange={(event) => setPractice((value) => ({ ...value, certificationUrl: event.target.value }))} placeholder={t("Evidence link (https://…)")} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm" />
              <input type="date" value={practice.certificationExpiresOn} onChange={(event) => setPractice((value) => ({ ...value, certificationExpiresOn: event.target.value }))} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm" />
            </div>
            <p className="mt-3 text-xs text-zinc-500">{practice.certificationVerifiedAt ? t("Certification currently verified. Editing and saving these details will require verification again.") : t("Evidence supplied here is not presented as verified until an administrator checks it.")}</p>
          </div>
          <button onClick={savePractice} disabled={savingPractice} className="justify-self-start rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
            {savingPractice ? t("Saving…") : t("Save growing practices")}
          </button>
        </div>
      </section>

      <section id="public-shop" className="mb-6 scroll-mt-6 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">{t("Public shop")}</h2>
        <p className="mt-1 text-sm text-zinc-500">
          {t("Off by default. While it is off, this farm appears nowhere public — not in the market, and not at its own shop address either. Turning it on publishes the crops that have an expected harvest, the weight expected, and how much is unclaimed. Customer details are never shown.")}
        </p>

        <div className="mt-5 rounded-2xl border border-zinc-200 p-4">
          <h3 className="text-sm font-semibold">{t("Position for nearest-farm sorting")}</h3>
          <p className="mt-1 text-xs leading-5 text-zinc-500">{t("Save the farm’s approximate public position. Buyers only use their own location after tapping “Sort by nearest”.")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={captureCoordinates} className="rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-semibold">{t("Use this device’s location")}</button>
            <button type="button" onClick={saveCoordinates} disabled={savingCoordinates || coordinates.latitude == null} className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">{savingCoordinates ? t("Saving…") : t("Save position")}</button>
            {coordinates.latitude != null && <span className="text-xs text-zinc-500">{coordinates.latitude.toFixed(4)}, {coordinates.longitude?.toFixed(4)}</span>}
          </div>
        </div>

        <div className="mt-5 grid gap-4 rounded-2xl bg-zinc-50 p-4">
          <label className="text-sm font-medium text-zinc-700">
            {t("Public phone or WhatsApp number")}
            <input
              value={fulfilment.contactPhone}
              onChange={(event) => setFulfilment((value) => ({ ...value, contactPhone: event.target.value }))}
              placeholder="+255 7xx xxx xxx"
              className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5"
            />
          </label>
          <label className="text-sm font-medium text-zinc-700">
            {t("How buyers receive orders")}
            <select
              value={fulfilment.fulfilmentMethod}
              onChange={(event) => setFulfilment((value) => ({ ...value, fulfilmentMethod: event.target.value }))}
              className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5"
            >
              <option value="collection">{t("Collection only")}</option>
              <option value="delivery">{t("Delivery only")}</option>
              <option value="both">{t("Collection or delivery")}</option>
            </select>
          </label>
          {fulfilment.fulfilmentMethod !== "delivery" && (
            <label className="text-sm font-medium text-zinc-700">
              {t("Collection instructions")}
              <textarea
                value={fulfilment.collectionInstructions}
                onChange={(event) => setFulfilment((value) => ({ ...value, collectionInstructions: event.target.value }))}
                placeholder={t("Where to collect, useful directions and available times")}
                rows={3}
                className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5"
              />
            </label>
          )}
          {fulfilment.fulfilmentMethod !== "collection" && (
            <label className="text-sm font-medium text-zinc-700">
              {t("Delivery area and arrangements")}
              <textarea
                value={fulfilment.deliveryArea}
                onChange={(event) => setFulfilment((value) => ({ ...value, deliveryArea: event.target.value }))}
                placeholder={t("Areas covered, delivery days and whether a fee applies")}
                rows={3}
                className="mt-2 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5"
              />
            </label>
          )}
          <button
            onClick={saveFulfilment}
            disabled={savingFulfilment}
            className="justify-self-start rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
          >
            {savingFulfilment ? t("Saving…") : t("Save buyer information")}
          </button>
        </div>

        {!listingAvailable ? (
          <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {t("The database does not have the market column yet. Run the pending migration and this switch will work.")}
          </p>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              onClick={() => toggleListing(!listed)}
              disabled={savingListing || listed === null}
              className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium transition disabled:opacity-60 ${
                listed ? "border border-zinc-200 text-zinc-700 hover:bg-zinc-100" : "bg-zinc-900 text-white hover:bg-zinc-800"
              }`}
            >
              {savingListing ? t("Saving...") : listed ? t("Take this farm off the market") : t("Publish this farm to the market")}
            </button>
            <span className={`rounded-full px-3 py-1 text-xs font-medium ${listed ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-500"}`}>
              {listed === null ? "…" : listed ? t("Public") : t("Not public")}
            </span>
            {listed && listingSlug && (
              <a href={`/${listingSlug}`} className="text-sm text-zinc-500 underline hover:text-zinc-700" target="_blank" rel="noreferrer">
                {t("View the shop")}
              </a>
            )}
          </div>
        )}
      </section>

      <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">{t("Shop pictures")}</h2>
        <p className="mt-1 text-sm text-zinc-500">
          {t("One picture for the top of the shop, and a photo of the produce for each crop — the harvested vegetable rather than the plant in the ground. Where a crop has no produce photo, the shop falls back to its plant photo from the Crops page.")}
        </p>

        {/* Hero */}
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-zinc-500">{t("Top of the shop")}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {heroUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={heroUrl} alt={t("Shop header")} className="h-24 w-40 rounded-xl object-cover" />
            ) : (
              <div className="flex h-24 w-40 items-center justify-center rounded-xl border border-dashed border-zinc-300 text-xs text-zinc-400">
                {t("No picture")}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100">
                <ImagePlus className="h-4 w-4" />
                {uploading === "hero" ? t("Uploading...") : heroUrl ? t("Swap picture") : t("Add picture")}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  disabled={uploading !== null}
                  onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; handleHeroFile(f); }}
                />
              </label>
              {heroUrl && (
                <button
                  onClick={removeHero}
                  disabled={uploading !== null}
                  className="rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-500 transition hover:bg-zinc-100 disabled:opacity-60"
                >
                  {t("Remove")}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Per crop */}
        <div className="mt-6">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-zinc-500">{t("Produce photos")}</p>
          {shopCrops.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-400">{t("No crops on this farm yet.")}</p>
          ) : (
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {shopCrops.map((crop) => (
                <label
                  key={crop.id}
                  className="group cursor-pointer overflow-hidden rounded-xl border border-zinc-200 transition hover:border-zinc-400"
                >
                  {crop.produce_image_url || crop.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={crop.produce_image_url ?? crop.image_url ?? ""}
                      alt={crop.crop_name}
                      className="h-24 w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-24 w-full items-center justify-center bg-zinc-50 text-xs text-zinc-400">
                      {t("No photo")}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="truncate text-xs font-medium">{crop.crop_name}</span>
                    <span className="shrink-0 text-[10px] text-zinc-400">
                      {uploading === crop.id ? "…" : crop.produce_image_url ? t("Swap") : t("Add")}
                    </span>
                  </div>
                  {!crop.produce_image_url && crop.image_url && (
                    <p className="px-3 pb-2 text-[10px] text-amber-700">{t("Showing the plant photo")}</p>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={uploading !== null}
                    onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; handleCropFile(crop.id, f); }}
                  />
                </label>
              ))}
            </div>
          )}
          <p className="mt-3 text-xs text-zinc-400">
            {t("Only crops with an expected harvest appear in the shop, so a photo here shows up once that crop has an estimate on the Harvest ETA sheet. Plant photos are taken on the Crops page.")}
          </p>
        </div>
      </section>

      <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">{t("Data Export")}</h2>
        <p className="mt-1 text-sm text-zinc-500">
          {t("Download all data for this farm in a single CSV file for backup, reporting, or offline work.")}
        </p>
        <button
          onClick={handleExportFarmData}
          disabled={!activeFarmId || exporting}
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60"
        >
          <Download className="h-4 w-4" />
          {exporting ? t("Exporting...") : t("Export farm data (CSV)")}
        </button>
      </section>

      {/* Delete Farm */}
      {activeFarm && userRole === "owner" && (
        <section className="mt-6 rounded-2xl border border-red-100 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-red-700">{t("Danger Zone")}</h2>
          <p className="mt-1 text-sm text-zinc-500">
            {t("Permanently delete this farm and all its data.")}
          </p>

          {deleteFarmStep === 0 && (
            <button
              onClick={() => setDeleteFarmStep(1)}
              className="mt-4 rounded-xl border border-red-200 px-5 py-2.5 text-sm font-medium text-red-600 transition hover:bg-red-50"
            >
              {t("Delete farm")}
            </button>
          )}
          {deleteFarmStep === 1 && (
            <div className="mt-4 flex items-center gap-3">
              <span className="text-sm text-red-600 font-medium">{t("Are you sure you want to delete “{name}”?", { name: activeFarm.name })}</span>
              <button
                onClick={() => setDeleteFarmStep(2)}
                className="rounded-xl bg-red-100 border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-200"
              >
                {t("Yes, delete")}
              </button>
              <button
                onClick={() => setDeleteFarmStep(0)}
                className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-500 hover:bg-zinc-100"
              >
                {t("Cancel")}
              </button>
            </div>
          )}
          {deleteFarmStep === 2 && (
            <div className="mt-4 flex items-center gap-3">
              <span className="text-sm text-red-700 font-semibold">{t("This cannot be undone. All farm data will be lost.")}</span>
              <button
                onClick={handleDeleteFarm}
                disabled={deletingFarm}
                className="rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deletingFarm ? t("Deleting…") : t("Permanently delete")}
              </button>
              <button
                onClick={() => setDeleteFarmStep(0)}
                className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-500 hover:bg-zinc-100"
              >
                {t("Cancel")}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
