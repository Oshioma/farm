"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { getFarms } from "@/lib/farm";
import type { Farm } from "@/lib/farm";
import { useFarmSelection } from "@/hooks/useFarmSelection";
import { useFarmRole } from "@/hooks/useFarmRole";
import { ManagerOnly } from "@/components/ManagerOnly";
import { useT, useLanguage } from "@/lib/i18n";
import { LanguageToggle } from "@/components/LanguageToggle";
import { useFormDraft } from "@/hooks/useFormDraft";

type Member = {
  id: string;
  profile_id: string;
  user_email: string | null;
  role_on_farm: string;
  created_at: string;
  /** Name from Settings or set by a manager. */
  full_name?: string | null;
};

type JoinRequest = {
  id: string;
  user_id: string;
  user_email: string | null;
  status: string;
  created_at: string;
};

function errMsg(err: unknown, fallback: string) {
  if (err instanceof Error) return err.message;
  return fallback;
}

export default function InvitePage() {
  const t = useT();
  const [lang, setLang] = useLanguage();
  const [farms, setFarms] = useState<Farm[]>([]);
  const [activeFarmId, setActiveFarmId] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [joinRequests, setJoinRequests] = useState<JoinRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteSuccess, setInviteSuccess] = useState("");
  const [savingRoleId, setSavingRoleId] = useState<string | null>(null);
  /* Managers name people here; the name shows on tasks instead of their email. */
  const [namingId, setNamingId] = useState<string | null>(null);
  const [nameDraft, setNameDraft, clearNameDraft] = useFormDraft(
    namingId && activeFarmId ? `member-name:${activeFarmId}:${namingId}` : null,
    { name: "" }
  );
  const [savingName, setSavingName] = useState(false);

  useFarmSelection({ farms, activeFarmId, setActiveFarmId });
  const { role, isManager, loading: roleLoading } = useFarmRole(activeFarmId);
  const isOwner = role === "owner";
  const activeFarmIdRef = useRef(activeFarmId);
  useEffect(() => {
    activeFarmIdRef.current = activeFarmId;
  }, [activeFarmId]);

  async function loadData(farmId: string) {
    const [membersRes, { data: requestRows }, { data: names }] = await Promise.all([
      fetch(`/api/members/list?farmId=${farmId}`).then(async (r) => {
        const text = await r.text();
        if (!text) return { members: [] };
        const json = JSON.parse(text);
        if (!r.ok) throw new Error(json.error || t("Failed to load members ({status})", { status: r.status }));
        return json;
      }),
      supabase.from("join_requests")
        .select("id, user_id, user_email, status, created_at")
        .eq("farm_id", farmId)
        .eq("status", "pending")
        .order("created_at", { ascending: true }),
      supabase.rpc("farm_member_names", { p_farm_id: farmId }),
    ]);
    if (activeFarmIdRef.current !== farmId) return;
    const nameById = new Map(((names ?? []) as { profile_id: string; full_name: string | null }[]).map((n) => [n.profile_id, n.full_name]));
    setMembers(((membersRes.members ?? []) as Member[]).map((m) => ({ ...m, full_name: nameById.get(m.profile_id) ?? null })));
    setJoinRequests((requestRows ?? []) as JoinRequest[]);
  }

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        const farmRows = await getFarms();
        setFarms(farmRows);
      } catch (err) {
        setError(errMsg(err, t("Failed to load")));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!activeFarmId) return;
    loadData(activeFarmId).catch((err) => setError(errMsg(err, t("Failed to load"))));
  }, [activeFarmId]);

  function startNaming(m: Member) {
    setNameDraft({ name: m.full_name ?? "" });
    setNamingId(m.profile_id);
  }

  async function saveName(m: Member) {
    setSavingName(true);
    setError("");
    const { error: err } = await supabase.rpc("set_farm_member_name", {
      p_farm_id: activeFarmId,
      p_profile_id: m.profile_id,
      p_name: nameDraft.name,
    });
    setSavingName(false);
    if (err) {
      setError(err.message);
      return;
    }
    const name = nameDraft.name.trim() || null;
    setMembers((prev) => prev.map((x) => (x.profile_id === m.profile_id ? { ...x, full_name: name } : x)));
    clearNameDraft();
    setNamingId(null);
  }

  function cancelNaming() {
    clearNameDraft();
    setNamingId(null);
  }

  async function handleAccept(req: JoinRequest) {
    setProcessingId(req.id);
    setError("");
    try {
      // Check if user is already a member of this farm
      const { data: existing } = await supabase
        .from("farm_members")
        .select("farm_id")
        .eq("profile_id", req.user_id)
        .eq("farm_id", activeFarmId);

      if (!existing || existing.length === 0) {
        const { error: insertErr } = await supabase.from("farm_members").insert({
          farm_id: activeFarmId,
          profile_id: req.user_id,
          user_email: req.user_email,
          role_on_farm: "worker",
        });
        if (insertErr) throw insertErr;
      }

      const { error: updateErr } = await supabase
        .from("join_requests")
        .update({ status: "accepted" })
        .eq("id", req.id);
      if (updateErr) throw updateErr;

      await loadData(activeFarmId);
    } catch (err: unknown) {
      const msg = err && typeof err === "object" && "message" in err ? (err as { message: string }).message : String(err);
      setError(t("Failed to accept request: {message}", { message: msg }));
    } finally {
      setProcessingId(null);
    }
  }

  async function handleReject(id: string) {
    setProcessingId(id);
    setError("");
    try {
      const { error: err } = await supabase.from("join_requests").update({ status: "rejected" }).eq("id", id);
      if (err) throw err;
      setJoinRequests((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(errMsg(err, t("Failed to reject request")));
    } finally {
      setProcessingId(null);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim() || !activeFarmId) return;
    setInviting(true);
    setError("");
    setInviteSuccess("");
    try {
      const res = await fetch("/api/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Failed to send invite"));
      setInviteSuccess(t("Invite sent to {email}", { email: inviteEmail.trim() }));
      setInviteEmail("");
    } catch (err) {
      setError(errMsg(err, t("Failed to send invite")));
    } finally {
      setInviting(false);
    }
  }

  async function removeMember(id: string) {
    setRemovingId(id);
    setError("");
    try {
      const res = await fetch("/api/members/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: id, farmId: activeFarmId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Failed to remove member"));
      await loadData(activeFarmId);
    } catch (err) {
      setError(errMsg(err, t("Failed to remove member")));
    } finally {
      setRemovingId(null);
    }
  }

  async function setMemberRole(id: string, newRole: string) {
    setSavingRoleId(id);
    setError("");
    try {
      const res = await fetch("/api/members/set-role", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: id, farmId: activeFarmId, role: newRole }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Failed to update role"));
      await loadData(activeFarmId);
    } catch (err) {
      setError(errMsg(err, t("Failed to update role")));
    } finally {
      setSavingRoleId(null);
    }
  }

  async function deleteUser(profileId: string) {
    setDeletingId(profileId);
    setConfirmDeleteId(null);
    setError("");
    try {
      const res = await fetch("/api/members/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId, farmId: activeFarmId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("Failed to delete user"));
      await loadData(activeFarmId);
    } catch (err) {
      setError(errMsg(err, t("Failed to delete user")));
    } finally {
      setDeletingId(null);
    }
  }

  function fmtDate(d: string) {
    return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }

  const activeFarm = farms.find((f) => f.id === activeFarmId);

  if (activeFarmId && !roleLoading && !isManager) {
    return <ManagerOnly title={t("Members — managers only")} />;
  }

  return (
    <main className="min-h-screen bg-stone-50 text-zinc-900">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:px-8">

        <header className="mb-6 rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-zinc-500">
                {t("Shamba Farm Manager")}
              </p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight">{t("Members")}</h1>
              {activeFarm && <p className="mt-1 text-sm text-zinc-500">{activeFarm.name}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {farms.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setActiveFarmId(f.id)}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                    activeFarmId === f.id
                      ? "bg-zinc-900 text-white"
                      : "border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100"
                  }`}
                >
                  {f.name}
                </button>
              ))}
              <LanguageToggle lang={lang} onChange={setLang} />
              <Link
                href="/farm"
                className="rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
              >
                {t("← Farm")}
              </Link>
            </div>
          </div>
        </header>

        {error && (
          <div className="mb-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500">{t("Loading…")}</div>
        ) : (
          <div className="space-y-6">

            {/* Invite new user */}
            <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
              <h2 className="text-xl font-semibold">{t("Invite a new user")}</h2>
              <p className="mt-1 text-sm text-zinc-500">{t("Send an email invite so they can create an account and join the farm.")}</p>
              {inviteSuccess && (
                <div className="mt-3 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{inviteSuccess}</div>
              )}
              <form onSubmit={handleInvite} className="mt-4 flex gap-2">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="new-member@example.com"
                  required
                  className="flex-1 rounded-2xl border border-zinc-300 px-4 py-2.5 text-sm outline-none focus:border-zinc-900"
                />
                <button
                  type="submit"
                  disabled={inviting}
                  className="rounded-2xl bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
                >
                  {inviting ? t("Sending...") : t("Send invite")}
                </button>
              </form>
            </div>

            {/* Join requests */}
            {joinRequests.length > 0 && (
              <div className="rounded-3xl border border-amber-200 bg-amber-50 p-6 shadow-sm">
                <h2 className="text-xl font-semibold text-amber-900">
                  {t("Join requests")}
                  <span className="ml-2 rounded-full bg-amber-200 px-2 py-0.5 text-sm font-medium text-amber-800">
                    {joinRequests.length}
                  </span>
                </h2>
                <p className="mt-1 text-sm text-amber-700">{t("People requesting access to your farm.")}</p>
                <div className="mt-4 space-y-2">
                  {joinRequests.map((req) => (
                    <div key={req.id} className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-white px-4 py-3">
                      <div>
                        <p className="text-sm text-zinc-600">{req.user_email ?? req.user_id}</p>
                        <p className="text-xs text-zinc-400">{fmtDate(req.created_at)}</p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleAccept(req)}
                          disabled={processingId === req.id}
                          className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
                        >
                          {t("Accept")}
                        </button>
                        <button
                          onClick={() => handleReject(req.id)}
                          disabled={processingId === req.id}
                          className="rounded-xl border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"
                        >
                          {t("Reject")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Current members */}
            <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
              <h2 className="text-xl font-semibold">{t("Members")}</h2>
              <p className="mt-1 text-sm text-zinc-500">{members.length === 1 ? t("1 person has access to this farm.") : t("{n} people have access to this farm.", { n: members.length })}</p>
              <div className="mt-4 space-y-2">
                {members.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-100 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      {namingId === m.profile_id ? (
                        <form
                          onSubmit={(e) => { e.preventDefault(); saveName(m); }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <input
                            autoFocus
                            value={nameDraft.name}
                            onChange={(e) => setNameDraft({ name: e.target.value })}
                            placeholder={t("First name")}
                            maxLength={60}
                            className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-sm outline-none focus:border-zinc-900"
                          />
                          <button type="submit" disabled={savingName} className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50">
                            {savingName ? t("Saving…") : t("Save")}
                          </button>
                          <button type="button" onClick={cancelNaming} className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50">
                            {t("Cancel")}
                          </button>
                        </form>
                      ) : (
                        <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-zinc-900">
                          {m.full_name ? <span>{m.full_name}</span> : <span className="text-zinc-400">{t("No name yet")}</span>}
                          {isManager && (
                            <button type="button" onClick={() => startNaming(m)} className="text-xs font-semibold text-emerald-700 hover:underline">
                              {m.full_name ? t("Edit name") : t("Add name")}
                            </button>
                          )}
                        </p>
                      )}
                      <p className="mt-0.5 break-all text-xs text-zinc-500">{m.user_email ?? t("No email")}</p>
                      <div className="mt-0.5 flex items-center gap-2">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                          m.role_on_farm === "owner" ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600"
                        }`}>{t(m.role_on_farm)}</span>
                        {isOwner && m.role_on_farm !== "owner" && (
                          <select
                            value={m.role_on_farm === "manager" ? "manager" : "worker"}
                            disabled={savingRoleId === m.id}
                            onChange={(e) => setMemberRole(m.id, e.target.value)}
                            aria-label={t("Set member role")}
                            className="rounded-lg border border-zinc-300 px-2 py-1 text-xs outline-none focus:border-zinc-900 disabled:opacity-50"
                          >
                            <option value="worker">{t("Worker")}</option>
                            <option value="manager">{t("Manager")}</option>
                          </select>
                        )}
                        {savingRoleId === m.id && <span className="text-xs text-zinc-400">{t("saving…")}</span>}
                        {!m.user_email && <span className="text-xs text-zinc-400">{t("ID: {id}…", { id: m.profile_id.slice(0, 8) })}</span>}
                      </div>
                    </div>
                    {m.role_on_farm !== "owner" && (
                      <div className="flex gap-2">
                        <button
                          onClick={() => removeMember(m.id)}
                          disabled={removingId === m.id}
                          className="rounded-xl border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-60"
                        >
                          {t("Remove")}
                        </button>
                        {confirmDeleteId === m.profile_id ? (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => deleteUser(m.profile_id)}
                              disabled={deletingId === m.profile_id}
                              className="rounded-xl bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
                            >
                              {deletingId === m.profile_id ? t("Deleting...") : t("Confirm")}
                            </button>
                            <button
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-xl border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
                            >
                              {t("Cancel")}
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteId(m.profile_id)}
                            className="rounded-xl border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                          >
                            {t("Delete user")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

          </div>
        )}
      </div>
    </main>
  );
}
