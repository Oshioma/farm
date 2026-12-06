"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase, getCurrentUser } from "@/lib/supabase";
import { useFocusTarget } from "@/hooks/useFocusTarget";
import type { FarmMember } from "@/lib/farm";
import { memberName } from "@/lib/farm";
import { ExpandableText } from "@/app/farm/components/ExpandableText";
import { LogHoursModal } from "@/app/farm/components/LogHoursModal";
import { useT } from "@/lib/i18n";
import { useFormDraft } from "@/hooks/useFormDraft";
import { richTextHtml, richTextClass } from "@/app/farm/components/RichTextEditor";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Moon,
  Sprout,
  Scissors,
  Wheat,
  Droplets,
  Droplet,
  Layers,
  Axe,
  Beef,
  Recycle,
  Bug,
  Leaf,
  Apple,
  FlaskConical,
  Trash2,
  CircleDot,
  Plus,
  Pencil,
  Check,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Bell,
  Sparkles,
  Repeat,
  FileText,
  ExternalLink,
  X,
  GripVertical,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  MOON_PHASES,
  TASK_CATEGORIES,
  REFERENCE_GUIDE,
  REFERENCE_NOTE,
  PHASE_GUIDANCE,
  PHASE_HEADLINE,
  PHASE_THEME,
  PHASE_ICONS,
  PHASE_MOON_EMOJI,
  BIODYNAMIC_ICONS,
  RECOMMENDATION_TEMPLATES,
  isAdvisory,
  toISODate,
  fromISODate,
  addDays,
  addMonths,
  startOfMonth,
  formatDayLabel,
  calcMoonPhase,
  moonAgeFraction,
  fractionDistance,
  type MoonPhase,
  type BiodynamicIconKey,
} from "@/app/lunar-planner/lunar-data";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type ViewMode = "1day" | "7day" | "30day";

interface LunarDay {
  id: string;
  date: string;
  calculated_moon_phase: string | null;
  manual_moon_phase: string | null;
  moon_phase_override: boolean | null;
  notes: string | null;
}

interface LunarTask {
  id: string;
  lunar_day_id: string | null;
  date: string;
  title: string;
  category: string | null;
  crop_or_activity: string | null;
  notes: string | null;
  status: string | null;
  reminder_date: string | null;
  reminder_note: string | null;
  reminder_status: string | null;
  assigned_to: string | null;
  carried_over_from: string | null;
  series_id: string | null;
  sop_ids: string[] | null;
  sort_order: number | null;
  /** A daily task's future day, drawn from its series; it is saved on the day itself. */
  preview?: boolean;
}

/* A daily task: stored once, copied onto each day (see add_daily_task_copies). */
interface LunarTaskSeries {
  id: string;
  title: string;
  category: string | null;
  crop_or_activity: string | null;
  notes: string | null;
  assigned_to: string | null;
  start_date: string;
  active: boolean;
  sop_ids: string[] | null;
  repeat: RepeatKind;
}

type RepeatKind = "daily" | "weekly" | "monthly";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/* Dates here are YYYY-MM-DD; read them as UTC so the weekday never shifts. */
function isoParts(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return { weekday: d.getUTCDay(), day: d.getUTCDate(), lastDay };
}

/* Whether a repeating task falls on a date. Mirrors task_repeats_on() in the database:
   weekly keeps the start date's weekday, monthly its day of the month (a 31st lands
   on the last day of shorter months). */
function repeatsOn(repeat: RepeatKind, start: string, date: string): boolean {
  if (date < start) return false;
  if (repeat === "daily") return true;
  const a = isoParts(start);
  const b = isoParts(date);
  if (repeat === "weekly") return a.weekday === b.weekday;
  return b.day === Math.min(a.day, b.lastDay);
}

/* The first day on or after `from` that a repeating task falls on. */
function firstRepeatOn(repeat: RepeatKind, start: string, from: string): string {
  let d = new Date(`${(from > start ? from : start)}T00:00:00Z`);
  for (let i = 0; i < 62; i++) {
    const iso = d.toISOString().slice(0, 10);
    if (repeatsOn(repeat, start, iso)) return iso;
    d = new Date(d.getTime() + 86400000);
  }
  return from;
}

const REPEAT_LABELS: Record<RepeatKind, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

/* An SOP from the farm's Systems page that a task can point at. */
interface PlannerSop {
  id: string;
  title: string;
  description: string | null;
  url: string | null;
  sop_category_id: string | null;
}

/* Lets the task cards, however deep, show SOP names and open one. */
const SopContext = createContext<{
  byId: Record<string, PlannerSop>;
  open: (id: string) => void;
  /** Saves a day's new order after a drag; ids are the tasks shown, in their new order. */
  reorder: (shownIds: string[]) => void;
  /** How each repeating task repeats, by series id. */
  repeatOf: Record<string, RepeatKind>;
}>({
  byId: {},
  open: () => {},
  reorder: () => {},
  repeatOf: {},
});

interface TaskForm {
  title: string;
  category: string;
  crop_or_activity: string;
  notes: string;
  status: string;
  date: string;
  reminder_date: string;
  reminder_note: string;
  reminder_status: string;
  assigned_to: string;
  /** "" means it happens once. */
  repeat: "" | RepeatKind;
  sop_ids: string[];
}

const BLANK_TASK: TaskForm = {
  title: "",
  category: "Planting",
  crop_or_activity: "",
  notes: "",
  status: "planned",
  date: "",
  reminder_date: "",
  reminder_note: "",
  reminder_status: "pending",
  assigned_to: "",
  repeat: "",
  sop_ids: [],
};

const TASK_SELECT =
  "id, lunar_day_id, date, title, category, crop_or_activity, notes, status, reminder_date, reminder_note, reminder_status, assigned_to, carried_over_from, series_id, sop_ids, sort_order";
const SERIES_SELECT = "id, title, category, crop_or_activity, notes, assigned_to, start_date, active, sop_ids, repeat";
const DAY_SELECT =
  "id, date, calculated_moon_phase, manual_moon_phase, moon_phase_override, notes";

// Icon per task category.
const CATEGORY_ICON: Record<string, LucideIcon> = {
  Planting: Sprout,
  Fertilising: FlaskConical,
  Pruning: Scissors,
  Harvesting: Wheat,
  Weeding: Trash2,
  Watering: Droplets,
  Soil: Layers,
  Processing: Axe,
  Livestock: Beef,
  Compost: Recycle,
  "Pest Control": Bug,
  "Seed Soaking": Droplet,
  "Medicinal Herbs": Leaf,
  "Fruit Trees": Apple,
  Other: CircleDot,
};

function errMsg(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err)
    return String((err as { message: unknown }).message);
  return fallback;
}

function isMoonPhase(v: string | null | undefined): v is MoonPhase {
  return !!v && (MOON_PHASES as readonly string[]).includes(v);
}

// Emoji + label for a biodynamic icon key, with phase-aware moon glyph.
function iconFor(key: BiodynamicIconKey, phase: MoonPhase) {
  const base = BIODYNAMIC_ICONS[key];
  return key === "moon" ? { emoji: PHASE_MOON_EMOJI[phase], label: phase } : base;
}

type Props = {
  // When true, renders as a section embedded in another page (no page
  // chrome / auth redirect of its own) instead of a standalone full page.
  embedded?: boolean;
  // When provided, the Tasks view becomes a shared team task list scoped to
  // this farm (visible/assignable to any farm member) instead of a personal,
  // user-only list.
  farmId?: string;
  members?: FarmMember[];
};

export default function LunarPlanner({ embedded = false, farmId, members }: Props) {
  const router = useRouter();
  const t = useT();
  const [userId, setUserId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"tasks" | "lunar">("tasks");
  const [error, setError] = useState("");

  const [view, setView] = useState<ViewMode>("7day");
  const [anchorISO, setAnchorISO] = useState<string>(() => toISODate(new Date()));

  const [days, setDays] = useState<Record<string, LunarDay>>({});
  const [tasks, setTasks] = useState<LunarTask[]>([]);
  const [dueReminders, setDueReminders] = useState<LunarTask[]>([]);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteFor, setSavingNoteFor] = useState<string | null>(null);

  /* seriesId is set when editing a daily task; taskId is missing for a future day not saved yet. */
  const [taskModal, setTaskModal] = useState<{ date: string; taskId?: string; seriesId?: string } | null>(null);
  const draftKey = taskModal ? (taskModal.seriesId ? `lunar-series:${taskModal.seriesId}` : taskModal.taskId ? `lunar-task:${taskModal.taskId}` : "lunar-task:new") : null;
  const [taskForm, setTaskForm, clearTaskDraft] = useFormDraft<TaskForm>(draftKey, BLANK_TASK);
  const [series, setSeries] = useState<LunarTaskSeries[]>([]);
  const [sops, setSops] = useState<PlannerSop[]>([]);
  const [sopCategories, setSopCategories] = useState<{ id: string; name: string }[]>([]);
  const [openSopId, setOpenSopId] = useState<string | null>(null);
  const sopById = useMemo(() => Object.fromEntries(sops.map((d) => [d.id, d])), [sops]);
  /* The task lists sit deep in the tree; they reach the planner's reorder through context. */
  const reorderRef = useRef<(ids: string[]) => void>(() => {});
  const sopContext = useMemo(
    () => ({
      byId: sopById,
      open: setOpenSopId,
      reorder: (ids: string[]) => reorderRef.current(ids),
      repeatOf: Object.fromEntries(series.map((s) => [s.id, s.repeat])) as Record<string, RepeatKind>,
    }),
    [sopById, series]
  );

  /* The farm's SOPs, for the task form's picker and the task cards. A personal
     planner (no farm) has none. */
  useEffect(() => {
    if (!farmId) return;
    let cancelled = false;
    (async () => {
      const [docRes, catRes] = await Promise.all([
        supabase
          .from("system_docs")
          .select("id, title, description, url, sop_category_id")
          .eq("farm_id", farmId)
          .eq("category", "sop")
          .order("title"),
        supabase.from("sop_categories").select("id, name").eq("farm_id", farmId).order("sort_order").order("name"),
      ]);
      if (cancelled) return;
      if (!docRes.error) setSops((docRes.data ?? []) as PlannerSop[]);
      if (!catRes.error) setSopCategories(catRes.data ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [farmId]);
  const [savingTask, setSavingTask] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [busyReminderId, setBusyReminderId] = useState<string | null>(null);
  const [hoursPromptTask, setHoursPromptTask] = useState<LunarTask | null>(null);
  const [loggingHours, setLoggingHours] = useState(false);

  const todayISO = toISODate(new Date());
  const anchor = useMemo(() => fromISODate(anchorISO), [anchorISO]);

  // -------------------------------------------------------------------------
  // Visible date range + list of days to render
  // -------------------------------------------------------------------------
  const { rangeStart, rangeEnd, visibleDates } = useMemo(() => {
    if (view === "1day") {
      return { rangeStart: anchorISO, rangeEnd: anchorISO, visibleDates: [anchorISO] };
    }
    if (view === "7day") {
      const dates = Array.from({ length: 7 }, (_, i) => toISODate(addDays(anchor, i)));
      return { rangeStart: dates[0], rangeEnd: dates[6], visibleDates: dates };
    }
    const first = startOfMonth(anchor);
    const next = addMonths(first, 1);
    const dates: string[] = [];
    for (let d = new Date(first); d < next; d = addDays(d, 1)) dates.push(toISODate(d));
    return { rangeStart: dates[0], rangeEnd: dates[dates.length - 1], visibleDates: dates };
  }, [view, anchor, anchorISO]);

  /* The week leads with today, or with its first day when today is elsewhere. */
  const featuredDate = visibleDates.includes(todayISO) ? todayISO : visibleDates[0];
  const restDates = visibleDates.filter((d) => d !== featuredDate);

  // -------------------------------------------------------------------------
  // Data loading
  // -------------------------------------------------------------------------
  const loadRange = useCallback(async (uid: string, start: string, end: string) => {
    let taskQuery = supabase
      .from("lunar_tasks")
      .select(TASK_SELECT)
      .gte("date", start)
      .lte("date", end)
      .order("sort_order", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });
    taskQuery = farmId ? taskQuery.eq("farm_id", farmId) : taskQuery.eq("user_id", uid);

    let seriesQuery = supabase.from("lunar_task_series").select(SERIES_SELECT).eq("active", true);
    seriesQuery = farmId ? seriesQuery.eq("farm_id", farmId) : seriesQuery.eq("user_id", uid).is("farm_id", null);

    const [dayRes, taskRes, seriesRes] = await Promise.all([
      supabase
        .from("lunar_days")
        .select(DAY_SELECT)
        .eq("user_id", uid)
        .gte("date", start)
        .lte("date", end),
      taskQuery,
      seriesQuery,
    ]);
    if (dayRes.error) throw dayRes.error;
    if (taskRes.error) throw taskRes.error;
    if (seriesRes.error) throw seriesRes.error;
    setSeries((seriesRes.data ?? []) as LunarTaskSeries[]);
    const dayMap: Record<string, LunarDay> = {};
    for (const d of (dayRes.data ?? []) as LunarDay[]) dayMap[d.date] = d;
    setDays(dayMap);
    setTasks((taskRes.data ?? []) as LunarTask[]);
  }, [farmId]);

  const loadReminders = useCallback(async (uid: string) => {
    let query = supabase
      .from("lunar_tasks")
      .select(TASK_SELECT)
      .eq("reminder_status", "pending")
      .not("reminder_date", "is", null)
      .lte("reminder_date", toISODate(new Date()))
      .order("reminder_date", { ascending: true });
    query = farmId ? query.eq("farm_id", farmId) : query.eq("user_id", uid);
    const { data, error: e } = await query;
    if (e) throw e;
    setDueReminders((data ?? []) as LunarTask[]);
  }, [farmId]);

  // Roll any planned (not done) task whose scheduled day has already passed
  // forward onto today, so overdue tasks stay visible instead of being
  // stranded in the past. The first day it was originally scheduled for is
  // preserved in carried_over_from (only set when still empty) so the UI can
  // show a "task probably for <date>" hint.
  const rollOverdueTasks = useCallback(async (uid: string) => {
    const today = toISODate(new Date());
    let query = supabase
      .from("lunar_tasks")
      .select("id, date, carried_over_from")
      .lt("date", today)
      .neq("status", "done")
      // A missed day of a daily task stays on its day; today has its own copy.
      .is("series_id", null);
    query = farmId ? query.eq("farm_id", farmId) : query.eq("user_id", uid);
    const { data, error: e } = await query;
    if (e) throw e;
    const overdue = (data ?? []) as {
      id: string;
      date: string;
      carried_over_from: string | null;
    }[];
    if (overdue.length === 0) return;
    await Promise.all(
      overdue.map((t) =>
        supabase
          .from("lunar_tasks")
          .update({ date: today, carried_over_from: t.carried_over_from ?? t.date })
          .eq("id", t.id)
      )
    );
  }, [farmId]);

  useEffect(() => {
    (async () => {
      try {
        const user = await getCurrentUser();
        if (!user) {
          router.push("/login");
          return;
        }
        setUserId(user.id);
      } catch (err) {
        setError(errMsg(err, "Failed to load session"));
        setLoading(false);
      }
    })();
  }, [router]);

  // Roll overdue tasks forward at most once per mount, before the first load,
  // so the moved tasks show up on today when the range is fetched.
  const rolledOverRef = useRef(false);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        setError("");
        if (!rolledOverRef.current) {
          rolledOverRef.current = true;
          await rollOverdueTasks(userId);
          // The cron job adds today's daily tasks after midnight; this covers
          // the gap if it has not run yet. Quiet and safe to repeat.
          await supabase.rpc("add_daily_task_copies", { p_date: toISODate(new Date()) });
        }
        await Promise.all([loadRange(userId, rangeStart, rangeEnd), loadReminders(userId)]);
      } catch (err) {
        if (!cancelled) setError(errMsg(err, "Failed to load planner"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, rangeStart, rangeEnd, loadRange, loadReminders, rollOverdueTasks]);

  async function refresh() {
    if (!userId) return;
    try {
      await Promise.all([loadRange(userId, rangeStart, rangeEnd), loadReminders(userId)]);
    } catch (err) {
      setError(errMsg(err, "Failed to refresh"));
    }
  }

  // -------------------------------------------------------------------------
  // Phase resolution — calculated by default, manual override when enabled
  // -------------------------------------------------------------------------
  const resolvedPhase = useCallback(
    (dateISO: string): { phase: MoonPhase; overridden: boolean } => {
      const day = days[dateISO];
      if (day?.moon_phase_override && isMoonPhase(day.manual_moon_phase)) {
        return { phase: day.manual_moon_phase, overridden: true };
      }
      return { phase: calcMoonPhase(fromISODate(dateISO)), overridden: false };
    },
    [days]
  );

  const tasksByDate = useMemo(() => {
    const map: Record<string, LunarTask[]> = {};
    for (const t of tasks) (map[t.date] ??= []).push(t);
    /* Days ahead show each repeating task as a preview until its copy is made on the day. */
    for (const date of visibleDates) {
      if (date <= todayISO) continue;
      for (const s of series) {
        if (!repeatsOn(s.repeat, s.start_date, date)) continue;
        if ((map[date] ?? []).some((t) => t.series_id === s.id)) continue;
        (map[date] ??= []).push({
          id: `preview:${s.id}:${date}`,
          lunar_day_id: null,
          date,
          title: s.title,
          category: s.category,
          crop_or_activity: s.crop_or_activity,
          notes: s.notes,
          status: "planned",
          reminder_date: null,
          reminder_note: null,
          reminder_status: "pending",
          assigned_to: s.assigned_to,
          carried_over_from: null,
          series_id: s.id,
          sop_ids: s.sop_ids,
          sort_order: null,
          preview: true,
        });
      }
    }
    return map;
  }, [tasks, series, visibleDates, todayISO]);

  const memberEmailMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of members ?? []) map[m.profile_id] = memberName(m);
    return map;
  }, [members]);

  /* Pick a person to see only their tasks. Chips list whoever has tasks in view. */
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const assigneeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const list of Object.values(tasksByDate)) {
      for (const task of list) if (task.assigned_to) counts[task.assigned_to] = (counts[task.assigned_to] ?? 0) + 1;
    }
    return counts;
  }, [tasksByDate]);
  const shownTasksByDate = useMemo(() => {
    if (assigneeFilter === "all") return tasksByDate;
    const map: Record<string, LunarTask[]> = {};
    for (const [date, list] of Object.entries(tasksByDate)) map[date] = list.filter((task) => task.assigned_to === assigneeFilter);
    return map;
  }, [tasksByDate, assigneeFilter]);

  /* A drag changes the order of the tasks shown; any hidden by the person
     filter keep their places, so one person's order never jumbles another's. */
  async function reorderDay(shownIds: string[]) {
    const date = tasks.find((task) => task.id === shownIds[0])?.date;
    if (!date) return;
    const dayTasks = tasks.filter((task) => task.date === date);
    const shown = new Set(shownIds);
    let next = 0;
    const ordered = dayTasks.map((task) => (shown.has(task.id) ? dayTasks.find((d) => d.id === shownIds[next++])! : task));
    setTasks((prev) => [
      ...prev.filter((task) => task.date !== date),
      ...ordered.map((task, index) => ({ ...task, sort_order: index })),
    ]);
    try {
      const results = await Promise.all(
        ordered.map((task, index) => supabase.from("lunar_tasks").update({ sort_order: index }).eq("id", task.id))
      );
      const failed = results.find((res) => res.error);
      if (failed?.error) throw failed.error;
    } catch (err) {
      setError(errMsg(err, "Failed to save the new order"));
      await refresh();
    }
  }
  reorderRef.current = reorderDay;

  // -------------------------------------------------------------------------
  // Best Next 3 Days — scan the next 30 days using calculated phases
  // -------------------------------------------------------------------------
  const bestDays = useMemo(() => {
    const start = fromISODate(todayISO);
    return RECOMMENDATION_TEMPLATES.map((tpl) => {
      let bestISO = "";
      let bestDist = Infinity;
      for (let i = 1; i <= 30; i++) {
        const d = addDays(start, i);
        if (calcMoonPhase(d) !== tpl.phase) continue;
        const dist = fractionDistance(moonAgeFraction(d), tpl.centre);
        if (dist < bestDist) {
          bestDist = dist;
          bestISO = toISODate(d);
        }
      }
      return { tpl, dateISO: bestISO };
    });
  }, [todayISO]);

  // Ensure a lunar_days row exists for a date, returning its id.
  async function ensureDay(dateISO: string, patch?: Partial<LunarDay>): Promise<string> {
    // Prefer the locally loaded day, but fall back to a direct fetch for dates
    // outside the visible range (e.g. when the date picker moves a task to a
    // far-off day) so we never clobber that day's existing notes / override.
    let existing = days[dateISO];
    if (!existing) {
      const { data: fetched } = await supabase
        .from("lunar_days")
        .select(DAY_SELECT)
        .eq("user_id", userId)
        .eq("date", dateISO)
        .maybeSingle();
      if (fetched) existing = fetched as LunarDay;
    }
    const payload: Record<string, unknown> = {
      user_id: userId,
      date: dateISO,
      calculated_moon_phase: calcMoonPhase(fromISODate(dateISO)),
      manual_moon_phase: patch?.manual_moon_phase ?? existing?.manual_moon_phase ?? null,
      moon_phase_override:
        patch?.moon_phase_override ?? existing?.moon_phase_override ?? false,
      notes: patch?.notes ?? existing?.notes ?? null,
    };
    const { data, error: e } = await supabase
      .from("lunar_days")
      .upsert(payload, { onConflict: "user_id,date" })
      .select(DAY_SELECT)
      .single();
    if (e) throw e;
    const row = data as LunarDay;
    setDays((prev) => ({ ...prev, [dateISO]: row }));
    return row.id;
  }

  async function handleToggleOverride(dateISO: string, enabled: boolean) {
    try {
      setError("");
      const current = resolvedPhase(dateISO).phase;
      await ensureDay(dateISO, {
        moon_phase_override: enabled,
        // Seed the manual value from the calculated phase when first enabling.
        manual_moon_phase: enabled
          ? days[dateISO]?.manual_moon_phase ?? current
          : days[dateISO]?.manual_moon_phase ?? null,
      });
    } catch (err) {
      setError(errMsg(err, "Failed to update moon phase"));
    }
  }

  async function handleChangeManualPhase(dateISO: string, phase: MoonPhase) {
    try {
      setError("");
      await ensureDay(dateISO, { moon_phase_override: true, manual_moon_phase: phase });
    } catch (err) {
      setError(errMsg(err, "Failed to update moon phase"));
    }
  }

  async function handleSaveNotes(dateISO: string) {
    const draft = noteDrafts[dateISO];
    if (draft === undefined) return;
    const current = days[dateISO]?.notes ?? "";
    if (draft === current) return;
    try {
      setSavingNoteFor(dateISO);
      setError("");
      await ensureDay(dateISO, { notes: draft.trim() ? draft : null });
    } catch (err) {
      setError(errMsg(err, "Failed to save notes"));
    } finally {
      setSavingNoteFor(null);
    }
  }

  // -------------------------------------------------------------------------
  // Task CRUD
  // -------------------------------------------------------------------------
  function openAddTask(dateISO: string) {
    setTaskForm({ ...BLANK_TASK, date: dateISO });
    setTaskModal({ date: dateISO });
  }

  const activeSeriesFor = (task: LunarTask) => (task.series_id ? series.find((s) => s.id === task.series_id) ?? null : null);

  function openEditTask(task: LunarTask) {
    const s = activeSeriesFor(task);
    if (s) {
      // A daily task is edited as a whole: the change applies from today on.
      setTaskForm({
        ...BLANK_TASK,
        title: s.title,
        category: s.category ?? "Other",
        crop_or_activity: s.crop_or_activity ?? "",
        notes: s.notes ?? "",
        status: task.status ?? "planned",
        date: task.date,
        reminder_date: task.reminder_date ?? "",
        reminder_note: task.reminder_note ?? "",
        reminder_status: task.reminder_status ?? "pending",
        assigned_to: s.assigned_to ?? "",
        repeat: s.repeat,
        sop_ids: s.sop_ids ?? [],
      });
      setTaskModal({ date: task.date, taskId: task.preview ? undefined : task.id, seriesId: s.id });
      return;
    }
    setTaskForm({
      title: task.title,
      category: task.category ?? "Other",
      crop_or_activity: task.crop_or_activity ?? "",
      notes: task.notes ?? "",
      status: task.status ?? "planned",
      date: task.date,
      reminder_date: task.reminder_date ?? "",
      reminder_note: task.reminder_note ?? "",
      reminder_status: task.reminder_status ?? "pending",
      assigned_to: task.assigned_to ?? "",
      repeat: "",
      sop_ids: task.sop_ids ?? [],
    });
    setTaskModal({ date: task.date, taskId: task.id });
  }

  function closeTaskModal() {
    clearTaskDraft();
    setTaskModal(null);
  }

  /* Stops a daily task: its open copies from today on go, finished days stay. */
  async function stopSeries(seriesId: string) {
    const today = toISODate(new Date());
    const { error: e1 } = await supabase.from("lunar_task_series").update({ active: false }).eq("id", seriesId);
    if (e1) throw e1;
    const { error: e2 } = await supabase
      .from("lunar_tasks")
      .delete()
      .eq("series_id", seriesId)
      .gte("date", today)
      .neq("status", "done");
    if (e2) throw e2;
  }

  async function handleSaveTask() {
    if (!taskModal) return;
    const title = taskForm.title.trim();
    if (!title) {
      setError("Task title is required.");
      return;
    }
    const targetDate = taskForm.date || taskModal.date;
    if (!targetDate) {
      setError("Task date is required.");
      return;
    }
    try {
      setSavingTask(true);
      setError("");
      const payload = {
        title,
        category: taskForm.category || null,
        crop_or_activity: taskForm.crop_or_activity.trim() || null,
        notes: taskForm.notes.trim() || null,
        status: taskForm.status || "planned",
        reminder_date: taskForm.reminder_date || null,
        reminder_note: taskForm.reminder_note.trim() || null,
        reminder_status: taskForm.reminder_date ? taskForm.reminder_status || "pending" : "pending",
        assigned_to: taskForm.assigned_to || null,
        sop_ids: Array.from(new Set(taskForm.sop_ids.filter(Boolean))),
      };
      const today = toISODate(new Date());
      const seriesFields = {
        title: payload.title,
        category: payload.category,
        crop_or_activity: payload.crop_or_activity,
        notes: payload.notes,
        assigned_to: payload.assigned_to,
        sop_ids: payload.sop_ids,
      };
      if (taskModal.seriesId && taskForm.repeat) {
        // Edit the repeating task, and every copy from today on that is still open.
        const current = series.find((s) => s.id === taskModal.seriesId);
        const repeat = taskForm.repeat;
        const repeatChanged = !!current && current.repeat !== repeat;
        // A new weekly or monthly rhythm follows the day the task was opened on.
        const start =
          repeatChanged && repeat !== "daily" ? taskModal.date : current?.start_date ?? today;
        const { error: e1 } = await supabase
          .from("lunar_task_series")
          .update({ ...seriesFields, repeat, start_date: start })
          .eq("id", taskModal.seriesId);
        if (e1) throw e1;
        if (repeatChanged) {
          // Open copies on days it no longer falls on go; today's copy is added if due.
          const { data: open, error: eo } = await supabase
            .from("lunar_tasks")
            .select("id, date")
            .eq("series_id", taskModal.seriesId)
            .gte("date", today)
            .neq("status", "done");
          if (eo) throw eo;
          const stale = (open ?? []).filter((c) => !repeatsOn(repeat, start, c.date)).map((c) => c.id);
          if (stale.length) {
            const { error: ed } = await supabase.from("lunar_tasks").delete().in("id", stale);
            if (ed) throw ed;
          }
          await supabase.rpc("add_daily_task_copies", { p_date: today });
        }
        const { error: e2 } = await supabase
          .from("lunar_tasks")
          .update(seriesFields)
          .eq("series_id", taskModal.seriesId)
          .gte("date", today)
          .neq("status", "done");
        if (e2) throw e2;
        if (taskModal.taskId) {
          const { error: e3 } = await supabase.from("lunar_tasks").update(payload).eq("id", taskModal.taskId);
          if (e3) throw e3;
        }
      } else if (taskModal.seriesId) {
        // Repeating was turned off: stop repeating, and keep this day
        // as a one-off if it was already saved.
        await stopSeries(taskModal.seriesId);
        // Stopping removes open copies from today on; a past or finished day survives.
        const { data: kept } = taskModal.taskId
          ? await supabase.from("lunar_tasks").select("id").eq("id", taskModal.taskId).maybeSingle()
          : { data: null };
        if (kept) {
          const { error: e } = await supabase.from("lunar_tasks").update(payload).eq("id", kept.id);
          if (e) throw e;
        } else {
          const { error: e } = await supabase.from("lunar_tasks").insert({
            ...payload,
            user_id: userId,
            farm_id: farmId ?? null,
            lunar_day_id: await ensureDay(targetDate),
            date: targetDate,
          });
          if (e) throw e;
        }
      } else if (taskForm.repeat) {
        // A new repeating task (or an existing task made repeating). Daily starts
        // on its date, never in the past; weekly and monthly keep the chosen
        // date's weekday or day of the month. The first day from today is saved
        // now, which also tells the farm about it; the rest are added quietly.
        const repeat = taskForm.repeat;
        const start = repeat === "daily" && targetDate < today ? today : targetDate;
        const first = firstRepeatOn(repeat, start, today);
        const { data: created, error: e1 } = await supabase
          .from("lunar_task_series")
          .insert({ ...seriesFields, repeat, user_id: userId, farm_id: farmId ?? null, start_date: start })
          .select("id")
          .single();
        if (e1) throw e1;
        if (taskModal.taskId && taskModal.date === first) {
          const { error: e2 } = await supabase
            .from("lunar_tasks")
            .update({ ...payload, series_id: created.id, carried_over_from: null })
            .eq("id", taskModal.taskId);
          if (e2) throw e2;
        } else {
          if (taskModal.taskId) {
            const { error: e2 } = await supabase.from("lunar_tasks").delete().eq("id", taskModal.taskId);
            if (e2) throw e2;
          }
          const { error: e3 } = await supabase.from("lunar_tasks").insert({
            ...payload,
            user_id: userId,
            farm_id: farmId ?? null,
            lunar_day_id: await ensureDay(first),
            date: first,
            series_id: created.id,
          });
          if (e3) throw e3;
        }
      } else if (taskModal.taskId) {
        // When the date is changed via the picker, re-home the task on the new
        // day and clear the roll-over hint — the user has deliberately
        // rescheduled it, so it's no longer "probably for" an earlier date.
        const dateChanged = targetDate !== taskModal.date;
        const datePatch = dateChanged
          ? {
              date: targetDate,
              lunar_day_id: await ensureDay(targetDate),
              carried_over_from: null,
            }
          : {};
        const { error: e } = await supabase
          .from("lunar_tasks")
          .update({ ...payload, ...datePatch })
          .eq("id", taskModal.taskId);
        if (e) throw e;
      } else {
        const dayId = await ensureDay(targetDate);
        const { error: e } = await supabase.from("lunar_tasks").insert({
          ...payload,
          user_id: userId,
          farm_id: farmId ?? null,
          lunar_day_id: dayId,
          date: targetDate,
        });
        if (e) throw e;
      }
      await refresh();
      closeTaskModal();
    } catch (err) {
      setError(errMsg(err, "Failed to save task"));
    } finally {
      setSavingTask(false);
    }
  }

  async function setTaskStatus(task: LunarTask, next: string) {
    try {
      setBusyTaskId(task.id);
      setError("");
      const { error: e } = await supabase
        .from("lunar_tasks")
        .update({ status: next })
        .eq("id", task.id);
      if (e) throw e;
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: next } : t)));
    } catch (err) {
      setError(errMsg(err, "Failed to update task"));
    } finally {
      setBusyTaskId(null);
    }
  }

  function handleToggleDone(task: LunarTask) {
    if (task.preview) return; // ticked off on the day itself
    if (task.status === "done") {
      setTaskStatus(task, "planned");
    } else if (farmId) {
      // Only prompt for hours when there's a farm to attribute them to.
      setHoursPromptTask(task);
    } else {
      setTaskStatus(task, "done");
    }
  }

  async function handleLogHoursAndComplete(data: { hours: number; workerName: string; notes: string }) {
    if (!farmId || !hoursPromptTask) return;
    try {
      setLoggingHours(true);
      setError("");
      const { error: insertError } = await supabase.from("work_hours").insert({
        farm_id: farmId,
        date: toISODate(new Date()),
        worker_name: data.workerName,
        hours: data.hours,
        role: "operational",
        notes: data.notes || null,
      });
      if (insertError) throw insertError;
      await setTaskStatus(hoursPromptTask, "done");
      setHoursPromptTask(null);
    } catch (err) {
      setError(errMsg(err, "Failed to log hours"));
    } finally {
      setLoggingHours(false);
    }
  }

  async function handleSkipHoursAndComplete() {
    if (!hoursPromptTask) return;
    const task = hoursPromptTask;
    setHoursPromptTask(null);
    await setTaskStatus(task, "done");
  }

  async function handleDeleteTask(task: LunarTask) {
    const s = activeSeriesFor(task);
    if (s) {
      if (!confirm(t("Stop \"{title}\" repeating? It goes from today and the days ahead; days already done stay.", { title: s.title }))) return;
      try {
        setBusyTaskId(task.id);
        setError("");
        await stopSeries(s.id);
        if (!task.preview && task.date < toISODate(new Date()) && task.status !== "done") {
          const { error: e } = await supabase.from("lunar_tasks").delete().eq("id", task.id);
          if (e) throw e;
        }
        await refresh();
      } catch (err) {
        setError(errMsg(err, "Failed to delete task"));
      } finally {
        setBusyTaskId(null);
      }
      return;
    }
    try {
      setBusyTaskId(task.id);
      setError("");
      const { error: e } = await supabase.from("lunar_tasks").delete().eq("id", task.id);
      if (e) throw e;
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      setDueReminders((prev) => prev.filter((t) => t.id !== task.id));
    } catch (err) {
      setError(errMsg(err, "Failed to delete task"));
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleSetReminderStatus(task: LunarTask, status: "done" | "skipped") {
    try {
      setBusyReminderId(task.id);
      setError("");
      const { error: e } = await supabase
        .from("lunar_tasks")
        .update({ reminder_status: status })
        .eq("id", task.id);
      if (e) throw e;
      setDueReminders((prev) => prev.filter((t) => t.id !== task.id));
      setTasks((prev) =>
        prev.map((t) => (t.id === task.id ? { ...t, reminder_status: status } : t))
      );
    } catch (err) {
      setError(errMsg(err, "Failed to update reminder"));
    } finally {
      setBusyReminderId(null);
    }
  }

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------
  function navigate(direction: -1 | 1) {
    if (view === "1day") setAnchorISO(toISODate(addDays(anchor, direction)));
    else if (view === "7day") setAnchorISO(toISODate(addDays(anchor, direction * 7)));
    else setAnchorISO(toISODate(addMonths(anchor, direction)));
  }

  function goToday() {
    setAnchorISO(toISODate(new Date()));
  }

  function openDay(dateISO: string) {
    setAnchorISO(dateISO);
    setView("1day");
  }

  const periodLabel = useMemo(() => {
    if (view === "1day") return formatDayLabel(anchor, { weekday: true, year: true });
    if (view === "7day") {
      const end = addDays(anchor, 6);
      return `${formatDayLabel(anchor, { short: true })} – ${formatDayLabel(end, {
        short: true,
        year: true,
      })}`;
    }
    return anchor.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  }, [view, anchor]);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  const openSop = openSopId ? sopById[openSopId] : null;

  return (
    <SopContext.Provider value={sopContext}>
    <main className={embedded ? "" : "min-h-screen bg-stone-50 text-zinc-900"}>
      <div className={embedded ? "" : "mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8"}>
        {embedded ? null : (
          <header className="mb-6 rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-zinc-500">
                  Shamba Online
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <Moon className="h-6 w-6 shrink-0 text-indigo-500" />
                  <div className="inline-flex rounded-full border border-zinc-200 bg-zinc-50 p-1">
                    {(
                      [
                        ["tasks", "Planner"],
                        ["lunar", "Lunar Farming Planner"],
                      ] as [typeof tab, string][]
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        onClick={() => setTab(key)}
                        className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                          tab === key ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-600 hover:text-zinc-900"
                        }`}
                      >
                        {t(label)}
                      </button>
                    ))}
                  </div>
                </div>
                {tab === "lunar" && (
                  <p className="mt-2 text-sm text-zinc-500">
                    {t("Plan farm tasks by the rhythm of the moon.")}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/farm"
                  className="rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
                >
                  ← {t("Farm")}
                </Link>
                <button
                  onClick={async () => {
                    await supabase.auth.signOut();
                    router.push("/login");
                  }}
                  className="rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
                >
                  {t("Sign out")}
                </button>
              </div>
            </div>
          </header>
        )}

        {error && (
          <div className="mb-6 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {t(error)}
          </div>
        )}

        {/* View switch & navigation; when embedded, the planner tabs share this line. */}
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-3xl border border-zinc-200 bg-white p-4 shadow-sm">
          {embedded && (
            <>
              <Moon className="h-5 w-5 shrink-0 text-indigo-500" />
              <div className="inline-flex rounded-full border border-zinc-200 bg-zinc-50 p-1">
                {(
                  [
                    ["tasks", "Planner"],
                    ["lunar", "Lunar Farming Planner"],
                  ] as [typeof tab, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTab(key)}
                    className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                      tab === key ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-600 hover:text-zinc-900"
                    }`}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="inline-flex rounded-full border border-zinc-200 bg-zinc-50 p-1">
            {(
              [
                ["1day", "1 Day"],
                ["7day", "7 Day"],
                ["30day", "Month"],
              ] as [ViewMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                onClick={() => setView(mode)}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                  view === mode ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                {t(label)}
              </button>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <span className="mr-1 hidden text-sm font-medium text-zinc-600 sm:inline">
              {periodLabel}
            </span>
            <button
              onClick={() => navigate(-1)}
              aria-label={t("Previous period")}
              className="rounded-full border border-zinc-200 p-2 text-zinc-600 transition hover:bg-zinc-100"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={goToday}
              className="rounded-full border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
            >
              {t("Today")}
            </button>
            <button
              onClick={() => navigate(1)}
              aria-label={t("Next period")}
              className="rounded-full border border-zinc-200 p-2 text-zinc-600 transition hover:bg-zinc-100"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <p className="mb-4 text-sm font-medium text-zinc-500 sm:hidden">{periodLabel}</p>
        {embedded && tab === "lunar" && (
          <p className="-mt-2 mb-4 text-sm text-zinc-500">{t("Plan farm goals by the rhythm of the moon.")}</p>
        )}

        {/* People with tasks in view: pick one to see only their tasks */}
        {(Object.keys(assigneeCounts).length > 0 || assigneeFilter !== "all") && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 text-zinc-400" />
            {[
              { key: "all", label: t("Everyone"), n: null as number | null },
              ...Object.entries(assigneeCounts)
                .map(([id, n]) => ({ key: id, label: memberEmailMap[id] ?? t("Assigned"), n: n as number | null }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            ].map((chip) => (
              <button
                key={chip.key}
                onClick={() => setAssigneeFilter(chip.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                  assigneeFilter === chip.key
                    ? "bg-indigo-600 text-white"
                    : "border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100"
                }`}
              >
                {chip.label}
                {chip.n !== null && <span className={assigneeFilter === chip.key ? "ml-1 text-indigo-200" : "ml-1 text-zinc-400"}>{chip.n}</span>}
              </button>
            ))}
          </div>
        )}

        {/* Day cards / month grid */}
        {loading ? (
          <div className="rounded-3xl border border-zinc-200 bg-white p-8 text-sm text-zinc-500 shadow-sm">
            {t("Loading…")}
          </div>
        ) : view === "30day" ? (
          <MonthGrid
            dates={visibleDates}
            todayISO={todayISO}
            resolvedPhase={resolvedPhase}
            tasksByDate={shownTasksByDate}
            onOpenDay={openDay}
            onAddTask={openAddTask}
            showLunar={tab === "lunar"}
          />
        ) : (
          <div className={view === "7day" ? "space-y-3" : "grid grid-cols-1 gap-4"}>
            {/* The week leads with one day in full — today when it is in range —
                and gives the rest a line each, so an empty Thursday no longer
                takes as much room as a ten-task Saturday. */}
            {(view === "7day" ? [featuredDate] : visibleDates).map((dateISO) => {
              const { phase, overridden } = resolvedPhase(dateISO);
              return (
                <DayCard
                  key={dateISO}
                  dateISO={dateISO}
                  large
                  isToday={dateISO === todayISO}
                  phase={phase}
                  overridden={overridden}
                  tasks={shownTasksByDate[dateISO] ?? []}
                  noteValue={noteDrafts[dateISO] ?? days[dateISO]?.notes ?? ""}
                  savingNote={savingNoteFor === dateISO}
                  busyTaskId={busyTaskId}
                  onToggleOverride={(en) => handleToggleOverride(dateISO, en)}
                  onChangeManualPhase={(p) => handleChangeManualPhase(dateISO, p)}
                  onNoteChange={(v) => setNoteDrafts((prev) => ({ ...prev, [dateISO]: v }))}
                  onNoteBlur={() => handleSaveNotes(dateISO)}
                  onAddTask={() => openAddTask(dateISO)}
                  onEditTask={openEditTask}
                  onToggleDone={handleToggleDone}
                  onDeleteTask={handleDeleteTask}
                  showLunar={tab === "lunar"}
                  memberEmailMap={memberEmailMap}
                />
              );
            })}

            {view === "7day" && restDates.length > 0 && (
              <div className="overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-sm">
                {restDates.map((dateISO) => (
                  <DayRow
                    key={dateISO}
                    dateISO={dateISO}
                    phase={resolvedPhase(dateISO).phase}
                    tasks={shownTasksByDate[dateISO] ?? []}
                    busyTaskId={busyTaskId}
                    memberEmailMap={memberEmailMap}
                    showLunar={tab === "lunar"}
                    onAddTask={() => openAddTask(dateISO)}
                    onEditTask={openEditTask}
                    onToggleDone={handleToggleDone}
                    onDeleteTask={handleDeleteTask}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Lunar Farming Guide — permanent reference, lunar mode only */}
        {tab === "lunar" && (
          <section className="mb-6 mt-6 rounded-3xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-6 shadow-sm">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-indigo-900">
              <BookOpen className="h-5 w-5" />
              {t("Lunar Farming Guide")}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {REFERENCE_GUIDE.map(({ phase, summary }) => {
                const theme = PHASE_THEME[phase];
                return (
                  <div key={phase} className={`rounded-2xl border ${theme.ring} bg-white/80 p-4`}>
                    <div className="mb-1.5 flex items-center gap-2">
                      <span>{PHASE_MOON_EMOJI[phase]}</span>
                      <span className="font-semibold">{t(phase)}</span>
                    </div>
                    <p className="text-sm leading-relaxed text-zinc-600">{t(summary)}</p>
                  </div>
                );
              })}
            </div>
            <p className="mt-4 rounded-2xl bg-indigo-50 px-4 py-3 text-sm italic leading-relaxed text-indigo-800">
              {t(REFERENCE_NOTE)}
            </p>
          </section>
        )}

        {/* Reminders due today */}
        {dueReminders.length > 0 && (
          <section className="mb-6 rounded-3xl border border-rose-200 bg-rose-50/60 p-5 shadow-sm">
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-rose-900">
              <Bell className="h-5 w-5" />
              {t("Reminders due today")}
              <span className="rounded-full bg-rose-200 px-2 py-0.5 text-xs font-semibold text-rose-800">
                {dueReminders.length}
              </span>
            </h2>
            <ul className="space-y-2">
              {dueReminders.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-col gap-2 rounded-2xl border border-rose-100 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <button
                      onClick={() => openDay(r.date)}
                      className="text-left font-medium text-zinc-800 hover:underline"
                    >
                      {r.reminder_note?.trim() || r.title}
                    </button>
                    <p className="text-xs text-zinc-500">
                      {r.title}
                      {r.reminder_date && (
                        <> {t("· due {date}", { date: formatDayLabel(fromISODate(r.reminder_date), { short: true }) })}</>
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      onClick={() => handleSetReminderStatus(r, "done")}
                      disabled={busyReminderId === r.id}
                      className="rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {t("Done")}
                    </button>
                    <button
                      onClick={() => handleSetReminderStatus(r, "skipped")}
                      disabled={busyReminderId === r.id}
                      className="rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50"
                    >
                      {t("Skip")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Best Next 3 Days — lunar mode only */}
        {tab === "lunar" && (
          <section className="mb-6 rounded-3xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-6 shadow-sm">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-emerald-900">
              <Sparkles className="h-5 w-5" />
              {t("Best Next 3 Days")}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {bestDays.map(({ tpl, dateISO }) => {
                const theme = PHASE_THEME[tpl.phase];
                return (
                  <div key={tpl.key} className={`rounded-2xl border ${theme.ring} bg-white p-4 shadow-sm`}>
                    <p className="text-sm font-semibold text-zinc-800">{t(tpl.title)}</p>
                    {dateISO ? (
                      <button
                        onClick={() => openDay(dateISO)}
                        className="mt-1 block text-left text-sm text-zinc-500 hover:underline"
                      >
                        {formatDayLabel(fromISODate(dateISO), { weekday: true })}
                      </button>
                    ) : (
                      <p className="mt-1 text-sm text-zinc-400">{t("No suitable day soon")}</p>
                    )}
                    <div className="mt-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${theme.badge}`}
                      >
                        <span aria-hidden>{PHASE_MOON_EMOJI[tpl.phase]}</span>
                        {t(tpl.phase)}
                      </span>
                    </div>
                    <ul className="mt-3 space-y-1 text-xs text-zinc-600">
                      {tpl.tasks.map((line) => (
                        <li key={line} className="flex gap-1.5">
                          <span className={`mt-1.5 h-1 w-1 shrink-0 rounded-full ${theme.dot}`} />
                          <span>{t(line)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* Task modal */}
      {taskModal && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-6 sm:items-center sm:py-10">
          <div className="flex w-full max-w-lg max-h-[calc(100vh-2rem)] flex-col rounded-3xl border border-zinc-200 bg-white p-6 shadow-xl sm:max-h-[calc(100vh-5rem)]">
            <h2 className="mb-1 text-lg font-semibold">
              {taskModal.taskId ? t("Edit task") : t("Add task")}
            </h2>
            <p className="mb-5 text-sm text-zinc-500">
              {formatDayLabel(fromISODate(taskForm.date || taskModal.date), {
                weekday: true,
                year: true,
              })}
            </p>
            <div className="space-y-3 overflow-y-auto pr-1">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-600">{t("Title")}</label>
                <input
                  autoFocus
                  className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                  value={taskForm.title}
                  onChange={(e) => setTaskForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder={t("Plant root tubers: ginger, turmeric")}
                />
              </div>
              <div className={`rounded-2xl border px-3 py-2.5 text-sm transition ${taskForm.repeat ? "border-emerald-300 bg-emerald-50" : "border-zinc-200"}`}>
                <span className="flex items-center gap-1.5 font-medium text-zinc-800"><Repeat className="h-3.5 w-3.5" />{t("Repeat")}</span>
                <div className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-white p-1 ring-1 ring-zinc-200">
                  {(["", "daily", "weekly", "monthly"] as const).map((r) => (
                    <button
                      key={r || "never"}
                      type="button"
                      onClick={() => setTaskForm((p) => ({ ...p, repeat: r }))}
                      className={`rounded-lg px-2 py-1.5 text-xs font-medium transition ${taskForm.repeat === r ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}
                    >
                      {r ? t(REPEAT_LABELS[r]) : t("Never")}
                    </button>
                  ))}
                </div>
                <span className="mt-2 block text-xs text-zinc-500">
                  {(() => {
                    const editing = taskModal.seriesId ? series.find((x) => x.id === taskModal.seriesId) : null;
                    if (taskModal.seriesId && !taskForm.repeat) return t("It stops repeating; days already done stay.");
                    if (!taskForm.repeat) return t("Happens once, on its date.");
                    // The day a weekly or monthly task keeps: the series' own, or the chosen date.
                    const anchor =
                      editing && editing.repeat === taskForm.repeat
                        ? editing.start_date
                        : editing
                          ? taskModal.date
                          : taskForm.date || taskModal.date;
                    if (!anchor && taskForm.repeat !== "daily") return t("Pick the date it starts on.");
                    const rhythm =
                      taskForm.repeat === "daily"
                        ? t("Shows on every day until you edit or delete it.")
                        : taskForm.repeat === "weekly"
                          ? t("Every {day}", { day: t(DAY_NAMES[isoParts(anchor).weekday]) })
                          : t("Day {n} of every month", { n: String(isoParts(anchor).day) });
                    return editing ? `${rhythm} ${t("Changes apply from today on.")}` : rhythm;
                  })()}
                </span>
              </div>
              {!taskModal.seriesId && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-600">{taskForm.repeat ? t("Starts on") : t("Date")}</label>
                  <input
                    type="date"
                    className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                    value={taskForm.date}
                    onChange={(e) => setTaskForm((p) => ({ ...p, date: e.target.value }))}
                  />
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-600">{t("Category")}</label>
                  <select
                    className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                    value={taskForm.category}
                    onChange={(e) => setTaskForm((p) => ({ ...p, category: e.target.value }))}
                  >
                    {TASK_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {t(c)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {/* SOPs to follow: one picker to start, more added one at a time. */}
              {farmId && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-600">
                    {t("SOP")} <span className="font-normal text-zinc-400">{t("(optional)")}</span>
                  </label>
                  {sops.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-zinc-200 px-3 py-2 text-xs text-zinc-400">
                      {t("No SOPs yet. Add them on the Systems page.")}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {(taskForm.sop_ids.length ? taskForm.sop_ids : [""]).map((sopId, index) => (
                        <div key={index} className="flex items-center gap-2">
                          <select
                            className="min-w-0 flex-1 rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                            value={sopId}
                            onChange={(e) =>
                              setTaskForm((p) => {
                                const next = p.sop_ids.length ? [...p.sop_ids] : [""];
                                next[index] = e.target.value;
                                return { ...p, sop_ids: next };
                              })
                            }
                          >
                            <option value="">{t("No SOP")}</option>
                            {[
                              ...sopCategories.map((c) => ({ key: c.id, name: c.name, docs: sops.filter((d) => d.sop_category_id === c.id) })),
                              {
                                key: "none",
                                name: t("No category"),
                                docs: sops.filter((d) => !d.sop_category_id || !sopCategories.some((c) => c.id === d.sop_category_id)),
                              },
                            ]
                              .filter((g) => g.docs.length > 0)
                              .map((g) => (
                                <optgroup key={g.key} label={g.name}>
                                  {g.docs.map((d) => (
                                    <option key={d.id} value={d.id} disabled={d.id !== sopId && taskForm.sop_ids.includes(d.id)}>
                                      {d.title}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                          </select>
                          {taskForm.sop_ids.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setTaskForm((p) => ({ ...p, sop_ids: p.sop_ids.filter((_, i) => i !== index) }))}
                              aria-label={t("Remove SOP")}
                              className="shrink-0 rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-100 hover:text-rose-600"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      ))}
                      {taskForm.sop_ids.length > 0 && taskForm.sop_ids.every(Boolean) && taskForm.sop_ids.length < sops.length && (
                        <button
                          type="button"
                          onClick={() => setTaskForm((p) => ({ ...p, sop_ids: [...p.sop_ids, ""] }))}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t("Add another SOP")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-600">
                  {t("Crop / activity")} <span className="font-normal text-zinc-400">{t("(optional)")}</span>
                </label>
                <input
                  className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                  value={taskForm.crop_or_activity}
                  onChange={(e) => setTaskForm((p) => ({ ...p, crop_or_activity: e.target.value }))}
                  placeholder={t("Ginger, turmeric…")}
                />
              </div>
              {members && members.length > 0 && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-600">{t("Assign to")}</label>
                  <select
                    className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                    value={taskForm.assigned_to}
                    onChange={(e) => setTaskForm((p) => ({ ...p, assigned_to: e.target.value }))}
                  >
                    <option value="">{t("Unassigned")}</option>
                    {members.map((m) => (
                      <option key={m.profile_id} value={m.profile_id}>
                        {memberName(m)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-600">{t("Notes")}</label>
                <textarea
                  className="min-h-[60px] w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                  value={taskForm.notes}
                  onChange={(e) => setTaskForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>

              {/* Reminder */}
              <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  <Bell className="h-3.5 w-3.5" /> {t("Reminder (optional)")}
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-600">
                      {t("Remind me on")}
                    </label>
                    <input
                      type="date"
                      className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                      value={taskForm.reminder_date}
                      onChange={(e) =>
                        setTaskForm((p) => ({ ...p, reminder_date: e.target.value }))
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-600">
                      {t("Reminder status")}
                    </label>
                    <select
                      className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 disabled:bg-zinc-100 disabled:text-zinc-400"
                      value={taskForm.reminder_status}
                      disabled={!taskForm.reminder_date}
                      onChange={(e) =>
                        setTaskForm((p) => ({ ...p, reminder_status: e.target.value }))
                      }
                    >
                      <option value="pending">{t("Pending")}</option>
                      <option value="done">{t("Done")}</option>
                      <option value="skipped">{t("Skipped")}</option>
                    </select>
                  </div>
                </div>
                <div className="mt-3">
                  <label className="mb-1.5 block text-xs font-medium text-zinc-600">
                    {t("Reminder note")}
                  </label>
                  <input
                    className="w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900"
                    value={taskForm.reminder_note}
                    onChange={(e) =>
                      setTaskForm((p) => ({ ...p, reminder_note: e.target.value }))
                    }
                    placeholder={t("Check ginger bed, water seedlings…")}
                  />
                </div>
              </div>
            </div>
            <div className="mt-5 flex gap-2 border-t border-zinc-100 pt-4">
              <button
                onClick={handleSaveTask}
                disabled={savingTask}
                className="rounded-2xl bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60"
              >
                {savingTask ? t("Saving…") : t("Save task")}
              </button>
              <button
                onClick={closeTaskModal}
                className="rounded-2xl border border-zinc-200 px-5 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
              >
                {t("Cancel")}
              </button>
            </div>
          </div>
        </div>
      )}

      {hoursPromptTask && (
        <LogHoursModal
          taskTitle={hoursPromptTask.title}
          defaultWorkerName={
            hoursPromptTask.assigned_to ? memberEmailMap[hoursPromptTask.assigned_to] ?? "" : ""
          }
          saving={loggingHours}
          onConfirm={handleLogHoursAndComplete}
          onSkip={handleSkipHoursAndComplete}
          onClose={() => setHoursPromptTask(null)}
        />
      )}

      {/* SOP opened from a task */}
      {openSop && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:px-4 sm:py-10"
          onClick={() => setOpenSopId(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-t-3xl border border-zinc-200 bg-white shadow-xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-100 p-5">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                  {sopCategories.find((c) => c.id === openSop.sop_category_id)?.name ?? t("SOP")}
                </p>
                <h2 className="mt-1 text-lg font-semibold leading-snug break-words">{openSop.title}</h2>
              </div>
              <button
                onClick={() => setOpenSopId(null)}
                aria-label={t("Close")}
                className="shrink-0 rounded-xl border border-zinc-200 p-2 text-zinc-500 transition hover:bg-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              {openSop.description ? (
                <div
                  className={`text-sm leading-relaxed ${richTextClass}`}
                  dangerouslySetInnerHTML={{ __html: richTextHtml(openSop.description) }}
                />
              ) : (
                <p className="text-sm text-zinc-400">{t("This SOP has no written steps yet.")}</p>
              )}
              {openSop.url && (
                <a
                  href={openSop.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100"
                >
                  {t("Open Google Doc")} <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
    </SopContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Biodynamic icon row
// ---------------------------------------------------------------------------
function IconRow({ phase, max }: { phase: MoonPhase; max?: number }) {
  const t = useT();
  const keys = max ? PHASE_ICONS[phase].slice(0, max) : PHASE_ICONS[phase];
  return (
    <div className="flex flex-wrap gap-1">
      {keys.map((k) => {
        const ic = iconFor(k, phase);
        return (
          <span
            key={k}
            title={t(ic.label)}
            className="inline-flex h-6 items-center rounded-full bg-zinc-100 px-1.5 text-sm leading-none"
          >
            <span aria-hidden>{ic.emoji}</span>
            <span className="sr-only">{t(ic.label)}</span>
          </span>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Today's Lunar Guidance block
// ---------------------------------------------------------------------------
function GuidanceBlock({ phase, theme }: { phase: MoonPhase; theme: typeof PHASE_THEME[MoonPhase] }) {
  const t = useT();
  return (
    <div className={`rounded-2xl ${theme.chip} px-3 py-2.5`}>
      <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
        <Moon className="h-3.5 w-3.5" /> {t("Today's Lunar Guidance")}
      </p>
      <ul className="space-y-0.5 text-xs leading-snug">
        {PHASE_GUIDANCE[phase].map((g, i) => {
          const advisory = isAdvisory(g);
          return (
            <li key={i} className={`flex gap-1.5 ${advisory ? "opacity-70" : ""}`}>
              <span
                className={`mt-1 shrink-0 ${
                  advisory ? "text-rose-500" : ""
                }`}
              >
                {advisory ? "⚠" : <span className={`inline-block h-1 w-1 rounded-full ${theme.dot}`} />}
              </span>
              <span className={advisory ? "italic" : ""}>{t(g)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Day card (1-day + 7-day views)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The list of tasks for one day. Shared by the full-width card and the
// collapsed day rows, so both behave the same when opened.
// ---------------------------------------------------------------------------
interface DayTaskListProps {
  tasks: LunarTask[];
  busyTaskId: string | null;
  memberEmailMap: Record<string, string>;
  /** Lay the tasks out in this many columns where there is room. */
  columns?: 1 | 2 | 3;
  onEditTask: (t: LunarTask) => void;
  onToggleDone: (t: LunarTask) => void;
  onDeleteTask: (t: LunarTask) => void;
}

function DayTaskList(props: DayTaskListProps) {
  const { tasks, busyTaskId, memberEmailMap, columns = 1, onEditTask, onToggleDone, onDeleteTask } = props;
  const t = useT();
  const sopCtx = useContext(SopContext);
  const dndId = useId(); // stable ids so server and browser render the same markup
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  /* Future days of a daily task are previews, so they stay put. */
  const sortableIds = tasks.filter((task) => !task.preview).map((task) => task.id);
  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = sortableIds.indexOf(String(active.id));
    const to = sortableIds.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    sopCtx.reorder(arrayMove(sortableIds, from, to));
  }
  /* A lunar task notification links here with ?task=<id>. */
  const focusTaskId = useFocusTarget("task", "lunar-task", true);
  const grid =
    columns === 3
      ? "grid grid-cols-1 gap-1.5 sm:grid-cols-2 xl:grid-cols-3"
      : columns === 2
        ? "grid grid-cols-1 gap-1.5 sm:grid-cols-2"
        : "space-y-1.5";
  return (
    <>
        {tasks.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-200 px-3 py-3 text-center text-xs text-zinc-400">
          {t("No tasks yet.")}
        </p>
      ) : (
        <DndContext id={dndId} sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={sortableIds} strategy={rectSortingStrategy}>
        <ul className={grid}>
          {tasks.map((task) => {
            const Icon = CATEGORY_ICON[task.category ?? "Other"] ?? CircleDot;
            const done = task.status === "done";
            const busy = busyTaskId === task.id;
            const preview = !!task.preview;
            return (
              <SortableTask key={task.id} id={task.id} disabled={preview || sortableIds.length < 2}>
              {({ setNodeRef, style, handle, dragging }) => (
              <li
                ref={setNodeRef}
                style={style}
                id={`lunar-task-${task.id}`}
                className={`flex items-start gap-2 rounded-xl border px-2.5 py-2 text-sm transition ${dragging ? "relative z-10 shadow-lg ring-2 ring-emerald-300 " : ""}${
                  focusTaskId === task.id
                    ? "border-emerald-400 bg-emerald-50/60 ring-2 ring-emerald-300"
                    : done
                      ? "border-emerald-100 bg-emerald-50/60"
                      : preview
                        ? "border-dashed border-zinc-200 bg-white"
                        : "border-zinc-100 bg-zinc-50"
                }`}
              >
                {handle && (
                  <button
                    type="button"
                    {...handle}
                    aria-label={t("Drag to reorder")}
                    title={t("Drag to reorder")}
                    className="-ml-1 mt-0.5 shrink-0 cursor-grab touch-none rounded p-0.5 text-zinc-300 transition hover:text-zinc-500 active:cursor-grabbing"
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                )}
                <button
                  onClick={() => onToggleDone(task)}
                  disabled={busy || preview}
                  title={preview ? t("Tick it off on the day") : undefined}
                  aria-label={done ? t("Mark as not done") : t("Mark as done")}
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                    done
                      ? "border-emerald-500 bg-emerald-500 text-white"
                      : "border-zinc-300 bg-white text-transparent hover:border-emerald-400"
                  }`}
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-1.5">
                    <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span
                      className={`font-medium break-words ${
                        done ? "text-zinc-400 line-through" : "text-zinc-800"
                      }`}
                    >
                      {task.title}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                    {task.category && (
                      <span className="rounded-full bg-white px-1.5 py-0.5 ring-1 ring-zinc-200">
                        {t(task.category)}
                      </span>
                    )}
                    {task.series_id && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-emerald-700 ring-1 ring-emerald-100">
                        <Repeat className="h-3 w-3" />
                        {t(REPEAT_LABELS[sopCtx.repeatOf[task.series_id]] ?? "Repeats")}
                      </span>
                    )}
                    {task.crop_or_activity && <span>· {task.crop_or_activity}</span>}
                    {task.reminder_date && task.reminder_status === "pending" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-rose-600 ring-1 ring-rose-100">
                        <Bell className="h-3 w-3" />
                        {formatDayLabel(fromISODate(task.reminder_date), { short: true })}
                      </span>
                    )}
                    {task.carried_over_from && !done && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-amber-700 ring-1 ring-amber-100"
                        title={t("Rolled over — originally scheduled for {date}", {
                          date: formatDayLabel(fromISODate(task.carried_over_from), {
                            weekday: true,
                            year: true,
                          }),
                        })}
                      >
                        {t("↪ probably for {date}", {
                          date: formatDayLabel(fromISODate(task.carried_over_from), { short: true }),
                        })}
                      </span>
                    )}
                    {task.assigned_to && (
                      <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 text-indigo-600 ring-1 ring-indigo-100">
                        {memberEmailMap[task.assigned_to] ?? t("Assigned")}
                      </span>
                    )}
                  </div>
                  {(task.sop_ids ?? []).some((id) => sopCtx.byId[id]) && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(task.sop_ids ?? []).map((id) => {
                        const sop = sopCtx.byId[id];
                        if (!sop) return null; // deleted SOPs just drop off
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => sopCtx.open(id)}
                            className="inline-flex max-w-full items-center gap-1 rounded-lg bg-white px-2 py-1 text-left text-[11px] font-medium text-emerald-800 ring-1 ring-emerald-200 transition hover:bg-emerald-50"
                          >
                            <FileText className="h-3 w-3 shrink-0" />
                            <span className="break-words">{sop.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {task.notes && (
                    <ExpandableText text={task.notes} className="mt-1 text-[11px] leading-snug text-zinc-500" />
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    onClick={() => onEditTask(task)}
                    disabled={busy}
                    aria-label={t("Edit task")}
                    className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-700"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => onDeleteTask(task)}
                    disabled={busy}
                    aria-label={t("Delete task")}
                    className="rounded-lg p-1 text-zinc-400 transition hover:bg-rose-100 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
              )}
              </SortableTask>
            );
          })}
        </ul>
        </SortableContext>
        </DndContext>
      )}
    </>
  );
}

/* One draggable task. The grip is the only handle, so taps on the tick box,
   SOP chips and buttons, and scrolling on a phone, never start a drag. */
function SortableTask(props: {
  id: string;
  disabled: boolean;
  children: (p: {
    setNodeRef: (el: HTMLElement | null) => void;
    style: React.CSSProperties;
    handle: Record<string, unknown> | null;
    dragging: boolean;
  }) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.id, disabled: props.disabled });
  return (
    <>
      {props.children({
        setNodeRef,
        style: { transform: CSS.Transform.toString(transform), transition },
        handle: props.disabled ? null : { ...attributes, ...listeners },
        dragging: isDragging,
      })}
    </>
  );
}

interface DayCardProps {
  dateISO: string;
  large: boolean;
  isToday: boolean;
  phase: MoonPhase;
  overridden: boolean;
  tasks: LunarTask[];
  noteValue: string;
  savingNote: boolean;
  busyTaskId: string | null;
  onToggleOverride: (enabled: boolean) => void;
  onChangeManualPhase: (p: MoonPhase) => void;
  onNoteChange: (v: string) => void;
  onNoteBlur: () => void;
  onAddTask: () => void;
  onEditTask: (t: LunarTask) => void;
  onToggleDone: (t: LunarTask) => void;
  onDeleteTask: (t: LunarTask) => void;
  showLunar: boolean;
  memberEmailMap: Record<string, string>;
}

function DayCard(props: DayCardProps) {
  const {
    dateISO,
    large,
    isToday,
    phase,
    overridden,
    tasks,
    noteValue,
    savingNote,
    busyTaskId,
    onToggleOverride,
    onChangeManualPhase,
    onNoteChange,
    onNoteBlur,
    onAddTask,
    onEditTask,
    onToggleDone,
    onDeleteTask,
    showLunar,
    memberEmailMap,
  } = props;
  const t = useT();
  const theme = PHASE_THEME[phase];
  const date = fromISODate(dateISO);
  const dayReminders = tasks.filter(
    (t) => t.reminder_date && t.reminder_status === "pending"
  );

  return (
    <div
      className={`flex flex-col rounded-3xl border bg-white shadow-sm transition ${
        isToday ? "border-emerald-400 ring-1 ring-emerald-200" : theme.ring
      } ${large ? "p-6" : "p-4"}`}
    >
      {/* Header: date + phase */}
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className={`font-semibold ${large ? "text-xl" : "text-base"}`}>
              {formatDayLabel(date, { short: !large })}
            </h3>
            {isToday && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
                {t("Today")}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400">
            {date.toLocaleDateString("en-GB", { weekday: "long" })}
          </p>
        </div>
        {showLunar && (
          <div className="text-right">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${theme.badge}`}
            >
              <span aria-hidden>{PHASE_MOON_EMOJI[phase]}</span>
              {t(phase)}
            </span>
            <p className="mt-1 text-[10px] text-zinc-400">
              {overridden ? t("Manual override") : t("Automatically calculated")}
            </p>
          </div>
        )}
      </div>

      {/* Biodynamic icons */}
      {showLunar && (
        <div className="mb-3">
          <IconRow phase={phase} />
        </div>
      )}

      {/* Manual moon phase override — editable in 1-day view */}
      {showLunar && large && (
        <div className="mb-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-3">
          <label className="flex items-center gap-2 text-sm font-medium text-zinc-700">
            <input
              type="checkbox"
              checked={overridden}
              onChange={(e) => onToggleOverride(e.target.checked)}
              className="rounded border-zinc-300"
            />
            {t("Override moon phase")}
          </label>
          {overridden && (
            <select
              value={phase}
              onChange={(e) => onChangeManualPhase(e.target.value as MoonPhase)}
              className="mt-2 w-full rounded-xl border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-zinc-900"
            >
              {MOON_PHASES.map((p) => (
                <option key={p} value={p}>
                  {t(p)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Tasks */}
      <div className="mb-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">
            {t("Tasks ({n})", { n: tasks.length })}
          </span>
          <button
            onClick={onAddTask}
            className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3" /> {t("Add")}
          </button>
        </div>
        <DayTaskList
          tasks={tasks}
          busyTaskId={busyTaskId}
          memberEmailMap={memberEmailMap}
          columns={large ? 3 : 1}
          onEditTask={onEditTask}
          onToggleDone={onToggleDone}
          onDeleteTask={onDeleteTask}
        />
      </div>

      {/* Today's Lunar Guidance — lunar mode only */}
      {showLunar && (
        <div className="mb-3">
          <GuidanceBlock phase={phase} theme={theme} />
        </div>
      )}

      {/* Reminders (1-day view) */}
      {large && dayReminders.length > 0 && (
        <div className="mb-3 rounded-2xl border border-rose-100 bg-rose-50/50 px-3 py-2.5">
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-rose-700">
            <Bell className="h-3.5 w-3.5" /> {t("Reminders")}
          </p>
          <ul className="space-y-1 text-xs text-zinc-600">
            {dayReminders.map((t) => (
              <li key={t.id} className="flex gap-1.5">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-rose-400" />
                <span>
                  {t.reminder_note?.trim() || t.title}
                  {t.reminder_date && (
                    <span className="text-zinc-400">
                      {" "}
                      · {formatDayLabel(fromISODate(t.reminder_date), { short: true })}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Notes */}
      <div className="mt-auto">
        <label className="mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">
          {t("Notes")} {savingNote && <span className="text-zinc-300">{t("saving…")}</span>}
        </label>
        <textarea
          value={noteValue}
          onChange={(e) => onNoteChange(e.target.value)}
          onBlur={onNoteBlur}
          placeholder={t("Observations, intentions…")}
          className={`w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 ${
            large ? "min-h-[80px]" : "min-h-[52px]"
          }`}
        />
      </div>
    </div>
  );
}


// ---------------------------------------------------------------------------
// One line per day for the rest of the week. A day is worth a whole card only
// when it has your attention; the others say what is on them and open in place.
// ---------------------------------------------------------------------------
interface DayRowProps {
  dateISO: string;
  phase: MoonPhase;
  tasks: LunarTask[];
  busyTaskId: string | null;
  memberEmailMap: Record<string, string>;
  showLunar: boolean;
  onAddTask: () => void;
  onEditTask: (t: LunarTask) => void;
  onToggleDone: (t: LunarTask) => void;
  onDeleteTask: (t: LunarTask) => void;
}

function DayRow(props: DayRowProps) {
  const { dateISO, phase, tasks, busyTaskId, memberEmailMap, showLunar, onAddTask, onEditTask, onToggleDone, onDeleteTask } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const date = fromISODate(dateISO);
  const done = tasks.filter((t) => t.status === "done").length;
  /* Enough of the titles to often save opening it at all. */
  const preview = tasks.slice(0, 2).map((t) => t.title).join(", ");

  return (
    <div className="border-b border-zinc-100 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap">
        <button
          onClick={() => tasks.length > 0 && setOpen(!open)}
          disabled={tasks.length === 0}
          className={`flex min-w-0 flex-1 items-center gap-3 text-left ${tasks.length > 0 ? "cursor-pointer" : "cursor-default"}`}
        >
          <span className="w-24 shrink-0 text-sm font-semibold">
            {formatDayLabel(date, { short: true })}
          </span>
          {showLunar && (
            <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-zinc-500 sm:flex">
              <span aria-hidden>{PHASE_MOON_EMOJI[phase]}</span>
              {t(phase)}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-sm">
            {tasks.length === 0 ? (
              <span className="text-zinc-400">{t("Nothing planned")}</span>
            ) : (
              <>
                <span className="font-medium">
                  {tasks.length === 1 ? t("1 task") : t("{n} tasks", { n: tasks.length })}
                </span>
                {done > 0 && <span className="text-zinc-400"> {t("· {n} done", { n: done })}</span>}
                <span className="text-zinc-500"> · {preview}</span>
                {tasks.length > 2 && <span className="text-zinc-400"> +{tasks.length - 2}</span>}
              </>
            )}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={onAddTask}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100"
          >
            <Plus className="h-3 w-3" /> {t("Add")}
          </button>
          {tasks.length > 0 && (
            <button
              onClick={() => setOpen(!open)}
              aria-label={open ? t("Collapse day") : t("Expand day")}
              className="rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-600"
            >
              <ChevronRight className={`h-4 w-4 transition-transform ${open ? "rotate-90" : ""}`} />
            </button>
          )}
        </div>
      </div>

      {open && tasks.length > 0 && (
        <div className="bg-zinc-50/70 px-4 pb-3 pt-1 sm:pl-[7.75rem]">
          <DayTaskList
            tasks={tasks}
            busyTaskId={busyTaskId}
            memberEmailMap={memberEmailMap}
            columns={2}
            onEditTask={onEditTask}
            onToggleDone={onToggleDone}
            onDeleteTask={onDeleteTask}
          />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Month grid (30-day compact view)
// ---------------------------------------------------------------------------
interface MonthGridProps {
  dates: string[];
  todayISO: string;
  resolvedPhase: (d: string) => { phase: MoonPhase; overridden: boolean };
  tasksByDate: Record<string, LunarTask[]>;
  onOpenDay: (d: string) => void;
  onAddTask: (d: string) => void;
  showLunar: boolean;
}

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function MonthGrid(props: MonthGridProps) {
  const { dates, todayISO, resolvedPhase, tasksByDate, onOpenDay, onAddTask, showLunar } = props;
  const t = useT();
  const firstDate = fromISODate(dates[0]);
  const leadingBlanks = (firstDate.getDay() + 6) % 7;

  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-3 shadow-sm sm:p-4">
      <div className="mb-2 grid grid-cols-7 gap-1.5 sm:gap-2">
        {WEEKDAY_LABELS.map((w) => (
          <div
            key={w}
            className="text-center text-[10px] font-semibold uppercase tracking-wide text-zinc-400 sm:text-xs"
          >
            {t(w)}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
        {Array.from({ length: leadingBlanks }).map((_, i) => (
          <div key={`blank-${i}`} className="min-h-[72px]" />
        ))}
        {dates.map((dateISO) => {
          const date = fromISODate(dateISO);
          const { phase } = resolvedPhase(dateISO);
          const theme = PHASE_THEME[phase];
          const dayTasks = tasksByDate[dateISO] ?? [];
          const isToday = dateISO === todayISO;
          return (
            <div
              key={dateISO}
              className={`group relative flex min-h-[72px] flex-col rounded-xl border p-1.5 transition sm:min-h-[104px] sm:p-2 ${
                isToday
                  ? "border-emerald-400 ring-1 ring-emerald-200"
                  : showLunar
                  ? theme.ring
                  : "border-zinc-200"
              } ${showLunar ? theme.soft : ""} hover:shadow-sm`}
            >
              <button
                onClick={() => onOpenDay(dateISO)}
                className="flex items-center justify-between text-left"
                title={showLunar ? t("{phase} — open day", { phase: t(phase) }) : t("Open day")}
              >
                <span
                  className={`text-xs font-semibold sm:text-sm ${
                    isToday ? "text-emerald-700" : "text-zinc-700"
                  }`}
                >
                  {date.getDate()}
                </span>
                {showLunar && (
                  <span aria-hidden className="text-sm leading-none">
                    {PHASE_MOON_EMOJI[phase]}
                  </span>
                )}
              </button>
              {showLunar && (
                <button
                  onClick={() => onOpenDay(dateISO)}
                  className="mt-1 flex flex-1 flex-col text-left"
                  title={t(phase)}
                >
                  <p className="hidden text-[10px] font-medium leading-tight text-zinc-500 sm:block">
                    {t(PHASE_HEADLINE[phase])}
                  </p>
                  <div className="mt-1 hidden sm:block">
                    <IconRow phase={phase} max={4} />
                  </div>
                </button>
              )}
              {!showLunar && <div className="flex-1" />}
              <div className="mt-1 flex items-center justify-between">
                {dayTasks.length > 0 ? (
                  <span className="rounded-full bg-white/80 px-1.5 text-[9px] font-medium text-zinc-500 ring-1 ring-zinc-200 sm:text-[10px]">
                    {dayTasks.length === 1 ? t("1 task") : t("{n} tasks", { n: dayTasks.length })}
                  </span>
                ) : (
                  <span />
                )}
                <button
                  onClick={() => onAddTask(dateISO)}
                  aria-label={t("Add task")}
                  className="rounded-md p-0.5 text-zinc-400 opacity-0 transition hover:bg-white hover:text-zinc-700 group-hover:opacity-100"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
