import { supabase, getCurrentUser } from "@/lib/supabase";
import {
  saveToCache,
  getFromCache,
  markCacheRefreshTime,
} from "@/lib/offline/storage";
import {
  isCacheStale,
  formatCacheAge,
} from "@/lib/offline/cache-manager";

// Helper to check if we're online
function isOnline(): boolean {
  if (typeof window === "undefined") return true;
  return navigator.onLine;
}

// Helper to try cache fallback
async function withCacheFallback<T>(
  cacheKey: string,
  storeName: "farms" | "zones" | "crops" | "tasks" | "activities" | "members" | "assets" | "expenses" | "pests" | "sales" | "fertilisations" | "compost" | "mulch" | "plants" | "harvestEta",
  fetchFn: () => Promise<T>,
  farmId?: string
): Promise<T> {
  try {
    if (!isOnline()) {
      console.log(`[Cache] Offline - attempting to load ${storeName} from cache`);
      const cached = await getFromCache<T>(storeName, cacheKey);
      if (cached) {
        console.log(
          `[Cache] Loaded ${storeName} from cache (${formatCacheAge(cached.timestamp)})`
        );
        return cached.data;
      }
      throw new Error("No cached data available");
    }

    // Online - try to fetch fresh data
    const data = await fetchFn();

    // Cache the result
    await saveToCache(storeName, cacheKey, data, farmId);
    await markCacheRefreshTime(storeName, Date.now());
    console.log(`[Cache] Cached fresh ${storeName} data`);

    return data;
  } catch (err) {
    // If fetch fails while online, try cache as fallback
    if (isOnline()) {
      console.log(
        `[Cache] Fetch failed for ${storeName}, trying cache fallback`
      );
      const cached = await getFromCache<T>(storeName, cacheKey);
      if (cached) {
        const stale = isCacheStale(cached.timestamp, storeName);
        console.log(
          `[Cache] Using cached ${storeName} (${formatCacheAge(cached.timestamp)})${stale ? " - STALE" : ""}`
        );
        return cached.data;
      }
    }

    // No cache available, throw the original error
    throw err;
  }
}

// Cache busting helper - adds timestamp to invalidate HTTP cache
function getBustParam(): string {
  return `_bust=${Date.now()}`;
}

// Reconstructs the full list of zone ids for a row that supports being
// logged against multiple beds: zone_id is the primary bed, extra_zone_ids
// is a JSON array of any additional beds.
function withZoneIds<T extends { zone_id: string | null; extra_zone_ids?: string | null; zone_ids?: string[] }>(
  rows: T[]
): T[] {
  for (const row of rows) {
    const ids: string[] = [];
    if (row.zone_id) ids.push(row.zone_id);
    if (row.extra_zone_ids) {
      try {
        const extra = JSON.parse(row.extra_zone_ids) as string[];
        for (const eid of extra) {
          if (eid && !ids.includes(eid)) ids.push(eid);
        }
      } catch { /* ignore bad JSON */ }
    }
    row.zone_ids = ids;
  }
  return rows;
}

export async function saveActiveFarmId(farmId: string): Promise<void> {
  try {
    const user = await getCurrentUser();
    if (!user) return;

    await supabase.auth.updateUser({
      data: { last_active_farm_id: farmId }
    });
    console.log("[Farm] Saved active farm ID to user profile:", farmId);
  } catch (err) {
    console.error("[Farm] Failed to save active farm ID:", err);
  }
}

export async function getActiveFarmId(): Promise<string | null> {
  try {
    const user = await getCurrentUser();
    if (!user) return null;

    const farmId = (user.user_metadata?.last_active_farm_id as string) || null;
    if (farmId) {
      console.log("[Farm] Loaded active farm ID from user profile:", farmId);
    }
    return farmId;
  } catch (err) {
    console.error("[Farm] Failed to load active farm ID:", err);
    return null;
  }
}

export type Farm = {
  id: string;
  name: string;
  slug: string;
  location: string | null;
  size_acres: number | null;
  /** Whether the farm's public shop is published. */
  list_in_market?: boolean | null;
};

export type Zone = {
  id: string;
  farm_id: string;
  name: string;
  code: string | null;
  size_acres: number | null;
  /* Set by the beds map when a bed is saved: the bed's stable id and where it
     sits on the map, so the map can be rebuilt from the zones alone. */
  bed_uid?: string | null;
  map_position?: { x: number; y: number; w: number; h: number; rotate?: number } | null;
};

export type Crop = {
  id: string;
  crop_name: string;
  variety: string | null;
  status: string | null;
  planted_on: string | null;
  expected_harvest_start: string | null;
  expected_harvest_end: string | null;
  estimated_yield_kg: number | null;
  actual_yield_kg: number | null;
  /** Pieces harvested so far, for counted crops (mangoes, watermelons). */
  actual_yield_units?: number | null;
  /** Average weight of one piece, used to estimate kilos from a count. */
  kg_per_unit?: number | null;
  expected_sale_price_per_kg: number | null;
  notes: string | null;
  medicinal_properties: string | null;
  /* Descriptive fields for the shopfront — see lib/cropDetails.ts. */
  flavour: string | null;
  appearance: string | null;
  size: string | null;
  best_eaten: string | null;
  nutritional_qualities: string | null;
  why_special: string | null;
  /** The plant growing. */
  image_url: string | null;
  /** The harvested produce — what the shop shows. */
  produce_image_url: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone: { name: string }[] | null;
  zone_ids?: string[];
};

export type GoalTimeframe = "month" | "year" | "3year";

export type Task = {
  id: string;
  title: string;
  description: string | null;
  status: string | null;
  priority: string | null;
  due_date: string | null;
  due_time: string | null;
  proof_required: boolean | null;
  zone_id: string | null;
  crop_id: string | null;
  assigned_to: string | null;
  goal_timeframe: GoalTimeframe;
  crop: { crop_name: string }[] | null;
  zone: { name: string }[] | null;
};

export type FarmMember = {
  id: string;
  profile_id: string;
  user_email: string | null;
  role_on_farm: string | null;
  /** The name the person gave in Settings, if any. */
  full_name?: string | null;
};

/* Phone-only accounts get a stand-in email on this domain. */
const PHONE_EMAIL_DOMAIN = "@farmers.shamba.online";

/** What to call a member: their first name, else the start of their email. */
export function memberName(m: Pick<FarmMember, "profile_id" | "user_email" | "full_name">): string {
  const first = m.full_name?.trim().split(/\s+/)[0];
  if (first) return first;
  if (m.user_email && !m.user_email.endsWith(PHONE_EMAIL_DOMAIN)) return m.user_email.split("@")[0];
  return `Member ${m.profile_id.slice(0, 4)}`;
}

export type Activity = {
  id: string;
  type: string;
  title: string;
  meta: string | null;
  created_at: string | null;
};

export type Expense = {
  id: string;
  category: string;
  amount: number | null;
  notes: string | null;
  vendor_name: string | null;
  expense_date: string;
  created_at: string | null;
  crop_id: string | null;
  zone_id: string | null;
  crop: { crop_name: string }[] | null;
  zone: { name: string }[] | null;
};

export type Asset = {
  id: string;
  name: string;
  category: string;
  purchase_date: string | null;
  purchase_price: number | null;
  paid_by: string | null;
  condition: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getFarms(): Promise<Farm[]> {
  return withCacheFallback(
    "farms_list",
    "farms",
    async () => {
      const user = await getCurrentUser();
      if (!user) return [];

      const { data: members, error: membersError } = await supabase
        .from("farm_members")
        .select("farm_id")
        .eq("profile_id", user.id);

      if (membersError) throw new Error(`getFarms failed: ${membersError.message}`);
      if (!members?.length) return [];

      const farmIds = members.map((m: { farm_id: string }) => m.farm_id);

      const { data, error } = await supabase
        .from("farms")
        .select("id, name, slug, location, size_acres, list_in_market")
        .in("id", farmIds)
        .eq("is_active", true)
        .order("name");

      if (error) throw new Error(`getFarms failed: ${error.message}`);
      return (data ?? []) as Farm[];
    }
  );
}

export async function getZones(farmId: string): Promise<Zone[]> {
  return withCacheFallback(
    `zones_${farmId}`,
    "zones",
    async () => {
      const { data, error } = await supabase
        .from("zones")
        .select("id, farm_id, name, code, size_acres, bed_uid, map_position")
        .eq("farm_id", farmId)
        .eq("is_active", true)
        .order("name");

      if (error) throw new Error(`getZones failed: ${error.message}`);
      return (data ?? []) as Zone[];
    },
    farmId
  );
}

export async function getCrops(farmId: string): Promise<Crop[]> {
  return withCacheFallback(
    `crops_${farmId}`,
    "crops",
    async () => {
      /* Selected with * rather than by name so a database missing a newer
         descriptive column still loads; the field simply reads as undefined. */
      const { data, error } = await supabase
        .from("crops")
        .select("*, zone:zones(name)")
        .eq("farm_id", farmId)
        .eq("is_active", true)
        .order("created_at", { ascending: false });

      if (error) throw new Error(`getCrops failed: ${error.message}`);

      const crops = (data ?? []) as Crop[];
      withZoneIds(crops);

      return crops;
    },
    farmId
  );
}

export async function getTasks(farmId: string): Promise<Task[]> {
  return withCacheFallback(
    `tasks_${farmId}`,
    "tasks",
    async () => {
      const { data, error } = await supabase
        .from("tasks")
        .select(
          `
          id,
          title,
          description,
          status,
          priority,
          due_date,
          due_time,
          proof_required,
          zone_id,
          crop_id,
          assigned_to,
          goal_timeframe,
          crop:crops(crop_name),
          zone:zones(name)
        `
        )
        .eq("farm_id", farmId)
        .order("due_date", { ascending: true, nullsFirst: false });

      if (error) throw new Error(`getTasks failed: ${error.message}`);
      return (data ?? []) as Task[];
    },
    farmId
  );
}

export async function getMembers(farmId: string): Promise<FarmMember[]> {
  const { data, error } = await supabase
    .from("farm_members")
    .select("id, profile_id, user_email, role_on_farm")
    .eq("farm_id", farmId);

  if (error) throw new Error(`getMembers failed: ${error.message}`);
  /* Names live on private profiles; this function shares them within the farm. */
  const { data: names } = await supabase.rpc("farm_member_names", { p_farm_id: farmId });
  const nameById = new Map(((names ?? []) as { profile_id: string; full_name: string | null }[]).map((n) => [n.profile_id, n.full_name]));
  return ((data ?? []) as FarmMember[]).map((m) => ({ ...m, full_name: nameById.get(m.profile_id) ?? null }));
}

export async function getActivities(farmId: string): Promise<Activity[]> {
  return withCacheFallback(
    `activities_${farmId}`,
    "activities",
    async () => {
      const { data, error } = await supabase
        .from("activities")
        .select("id, type, title, meta, created_at")
        .eq("farm_id", farmId)
        .order("created_at", { ascending: false })
        .limit(10);

      if (error) throw new Error(`getActivities failed: ${error.message}`);
      return (data ?? []) as Activity[];
    },
    farmId
  );
}

export async function getExpenses(farmId: string): Promise<Expense[]> {
  return withCacheFallback(
    `expenses_${farmId}`,
    "expenses",
    async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select(
          `
          id,
          category,
          amount,
          notes,
          vendor_name,
          expense_date,
          created_at,
          crop_id,
          zone_id,
          crop:crops(crop_name),
          zone:zones(name)
        `
        )
        .eq("farm_id", farmId)
        .order("expense_date", { ascending: false });

      if (error) throw new Error(`getExpenses failed: ${error.message}`);
      return (data ?? []) as Expense[];
    },
    farmId
  );
}

export type CompanionEntry = {
  id: string;
  farm_id: string;
  vegetable_type: string;
  variety: string | null;
  num_seeds: string | null;
  date: string | null;
  companion: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getCompanionPlanting(farmId: string): Promise<CompanionEntry[]> {
  const { data, error } = await supabase
    .from("companion_planting")
    .select("id, farm_id, vegetable_type, variety, num_seeds, date, companion, notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: true });

  if (error) throw new Error(`getCompanionPlanting failed: ${error.message}`);
  return (data ?? []) as CompanionEntry[];
}

export type PlantingPlanEntry = {
  id: string;
  species_name: string;
  category: string;
  strata: string | null;
  role: string | null;
  seedlings_to_start: number | null;
  target_count: string | null;
  propagation_method: string | null;
  notes: string | null;
  sort_order: number;
};

export async function getPlantingPlan(farmId: string): Promise<PlantingPlanEntry[]> {
  const { data, error } = await supabase
    .from("planting_plan")
    .select("id, species_name, category, strata, role, seedlings_to_start, target_count, propagation_method, notes, sort_order")
    .eq("farm_id", farmId)
    .order("sort_order");

  if (error) throw new Error(`getPlantingPlan failed: ${error.message}`);
  return (data ?? []) as PlantingPlanEntry[];
}

export async function getAssets(farmId: string): Promise<Asset[]> {
  const { data, error } = await supabase
    .from("assets")
    .select("id, name, category, purchase_date, purchase_price, paid_by, condition, notes, created_at")
    .eq("farm_id", farmId)
    .order("purchase_date", { ascending: false });

  if (error) throw new Error(`getAssets failed: ${error.message}`);
  return (data ?? []) as Asset[];
}

export type Want = {
  id: string;
  farm_id: string;
  name: string;
  price: number | null;
  notes: string | null;
  created_at: string | null;
};

export async function getWants(farmId: string): Promise<Want[]> {
  const { data, error } = await supabase
    .from("wants")
    .select("id, farm_id, name, price, notes, created_at")
    .eq("farm_id", farmId)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`getWants failed: ${error.message}`);
  return (data ?? []) as Want[];
}

export type WantWithFarm = Want & { farm_name: string };

export async function getOtherFarmsWants(currentFarmId: string): Promise<WantWithFarm[]> {
  const user = await getCurrentUser();
  if (!user) return [];

  const { data: memberships, error: membersError } = await supabase
    .from("farm_members")
    .select("farm_id")
    .eq("profile_id", user.id);
  if (membersError) throw new Error(`getOtherFarmsWants failed: ${membersError.message}`);

  const farmIds = (memberships ?? [])
    .map((m: { farm_id: string }) => m.farm_id)
    .filter((id: string) => id !== currentFarmId);
  if (!farmIds.length) return [];

  const { data: farmsData, error: farmsErr } = await supabase
    .from("farms")
    .select("id, name")
    .in("id", farmIds)
    .eq("is_active", true);
  if (farmsErr) throw new Error(`getOtherFarmsWants failed: ${farmsErr.message}`);

  const farmNameMap = new Map<string, string>();
  for (const f of farmsData ?? []) farmNameMap.set(f.id, f.name);

  const visibleIds = Array.from(farmNameMap.keys());
  if (!visibleIds.length) return [];

  const { data, error } = await supabase
    .from("wants")
    .select("id, farm_id, name, price, notes, created_at")
    .in("farm_id", visibleIds)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`getOtherFarmsWants failed: ${error.message}`);

  return ((data ?? []) as Want[]).map((w) => ({
    ...w,
    farm_name: farmNameMap.get(w.farm_id) ?? "",
  }));
}

export type Sale = {
  id: string;
  farm_id: string;
  crop_id: string | null;
  buyer_name: string | null;
  quantity_kg: number | null;
  price_per_kg: number | null;
  total_amount: number | null;
  sale_date: string;
  notes: string | null;
  created_at: string | null;
  crop: { crop_name: string }[] | null;
};

export async function getSales(farmId: string): Promise<Sale[]> {
  const { data, error } = await supabase
    .from("sales")
    .select(
      `
      id,
      farm_id,
      crop_id,
      buyer_name,
      quantity_kg,
      price_per_kg,
      total_amount,
      sale_date,
      notes,
      created_at,
      crop:crops(crop_name)
    `
    )
    .eq("farm_id", farmId)
    .order("sale_date", { ascending: false });

  if (error) throw new Error(`getSales failed: ${error.message}`);
  return (data ?? []) as Sale[];
}

/* A shop order the customer has collected: money in, alongside logged sales. */
export type CollectedOrder = {
  id: string;
  crop_id: string | null;
  quantity_kg: number | null;
  price_per_kg: number | null;
  actual_quantity_kg: number | null;
  actual_price_per_kg: number | null;
  reservation_reference: string | null;
  collected_at: string | null;
  updated_at: string | null;
  notes: string | null;
  customer: { name: string }[] | { name: string } | null;
  crop: { crop_name: string }[] | { crop_name: string } | null;
};

export async function getCollectedOrders(farmId: string): Promise<CollectedOrder[]> {
  const { data, error } = await supabase
    .from("customer_orders")
    .select(
      "id, crop_id, quantity_kg, price_per_kg, actual_quantity_kg, actual_price_per_kg, reservation_reference, collected_at, updated_at, notes, customer:customers(name), crop:crops(crop_name)"
    )
    .eq("farm_id", farmId)
    .eq("status", "collected")
    .order("collected_at", { ascending: false });

  if (error) throw new Error(`getCollectedOrders failed: ${error.message}`);
  return (data ?? []) as CollectedOrder[];
}

export type Plant = {
  id: string;
  farm_id: string;
  name: string | null;
  image_url: string | null;
  notes: string | null;
  medicinal_properties: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone_ids?: string[];
  created_at: string | null;
};

export async function getPlants(farmId: string): Promise<Plant[]> {
  const { data, error } = await supabase
    .from("plants")
    .select("id, farm_id, name, image_url, notes, medicinal_properties, zone_id, extra_zone_ids, created_at")
    .eq("farm_id", farmId)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`getPlants failed: ${error.message}`);

  const plants = (data ?? []) as Plant[];
  withZoneIds(plants);

  return plants;
}

export type TreeEntry = {
  id: string;
  farm_id: string;
  tree_name: string;
  number_of_trees: number | null;
  date_planted: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getTreeRegistry(farmId: string): Promise<TreeEntry[]> {
  const { data, error } = await supabase
    .from("tree_registry")
    .select("id, farm_id, tree_name, number_of_trees, date_planted, notes, created_at")
    .eq("farm_id", farmId)
    .order("date_planted", { ascending: true, nullsFirst: false });
  if (error) throw new Error(`getTreeRegistry failed: ${error.message}`);
  return (data ?? []) as TreeEntry[];
}

export type Pest = {
  id: string;
  pest_name: string;
  severity: string;
  description: string | null;
  action_taken: string | null;
  image_url: string | null;
  logged_date: string;
  created_at: string | null;
  crop_id: string | null;
  zone_id: string | null;
  crop: { crop_name: string }[] | null;
  zone: { name: string }[] | null;
};

export async function getPests(farmId: string): Promise<Pest[]> {
  const { data, error } = await supabase
    .from("pest_logs")
    .select(
      `
      id,
      pest_name,
      severity,
      description,
      action_taken,
      image_url,
      logged_date,
      created_at,
      crop_id,
      zone_id,
      crop:crops(crop_name),
      zone:zones(name)
    `
    )
    .eq("farm_id", farmId)
    .order("logged_date", { ascending: false })
    .limit(30);

  if (error) throw new Error(`getPests failed: ${error.message}`);
  return (data ?? []) as Pest[];
}

export type SoilTestEntry = {
  id: string;
  farm_id: string;
  date: string | null;
  location: string | null;
  action: string | null;
  result: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getSoilTests(farmId: string): Promise<SoilTestEntry[]> {
  const { data, error } = await supabase
    .from("soil_tests")
    .select("id, farm_id, date, location, action, result, notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: false });

  if (error) throw new Error(`getSoilTests failed: ${error.message}`);
  return (data ?? []) as SoilTestEntry[];
}

export type SoilImprovement = {
  id: string;
  farm_id: string;
  date: string | null;
  bed: string | null;
  method: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getSoilImprovements(farmId: string): Promise<SoilImprovement[]> {
  const { data, error } = await supabase
    .from("soil_improvements")
    .select("id, farm_id, date, bed, method, notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: true });

  if (error) throw new Error(`getSoilImprovements failed: ${error.message}`);
  return (data ?? []) as SoilImprovement[];
}

export type CompostEntry = {
  id: string;
  farm_id: string;
  compost_type: string | null;
  date: string | null;
  ready_to_use_date: string | null;
  materials_used: string | null;
  place: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone_ids?: string[];
  zone: { name: string }[] | null;
  notes: string | null;
  created_at: string | null;
};

export async function getCompost(farmId: string): Promise<CompostEntry[]> {
  const { data, error } = await supabase
    .from("compost")
    .select("id, farm_id, compost_type, date, ready_to_use_date, materials_used, place, zone_id, extra_zone_ids, zone:zones(name), notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: true });

  if (error) throw new Error(`getCompost failed: ${error.message}`);
  return withZoneIds((data ?? []) as CompostEntry[]);
}

export type MulchEntry = {
  id: string;
  farm_id: string;
  mulch_type: string | null;
  date: string | null;
  source: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone_ids?: string[];
  zone: { name: string }[] | null;
  notes: string | null;
  created_at: string | null;
};

export async function getMulch(farmId: string): Promise<MulchEntry[]> {
  const { data, error } = await supabase
    .from("mulch")
    .select("id, farm_id, mulch_type, date, source, zone_id, extra_zone_ids, zone:zones(name), notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: false });

  if (error) throw new Error(`getMulch failed: ${error.message}`);
  return withZoneIds((data ?? []) as MulchEntry[]);
}

export type SeedCollectionEntry = {
  id: string;
  farm_id: string;
  plant: string;
  distance: string | null;
  notes: string | null;
  notes2: string | null;
  created_at: string | null;
};

export async function getSeedCollection(farmId: string): Promise<SeedCollectionEntry[]> {
  const { data, error } = await supabase
    .from("seed_collection")
    .select("id, farm_id, plant, distance, notes, notes2, created_at")
    .eq("farm_id", farmId)
    .order("plant");

  if (error) throw new Error(`getSeedCollection failed: ${error.message}`);
  return (data ?? []) as SeedCollectionEntry[];
}

export type FertilisationEntry = {
  id: string;
  farm_id: string;
  date: string | null;
  fertiliser: string | null;
  ready_to_use: string | null;
  bin_colour: string | null;
  plants: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone_ids?: string[];
  zone: { name: string }[] | null;
  notes: string | null;
  next_fertilise_date: string | null;
  next_fertilise_task_id: string | null;
  created_at: string | null;
};

export async function getFertilisations(farmId: string): Promise<FertilisationEntry[]> {
  const { data, error } = await supabase
    .from("fertilisations")
    .select("id, farm_id, date, fertiliser, ready_to_use, bin_colour, plants, zone_id, extra_zone_ids, zone:zones(name), notes, next_fertilise_date, next_fertilise_task_id, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: false });

  if (error) throw new Error(`getFertilisations failed: ${error.message}`);
  return withZoneIds((data ?? []) as FertilisationEntry[]);
}

export type PestControlEntry = {
  id: string;
  farm_id: string;
  date: string | null;
  product: string | null;
  target_pest: string | null;
  method: string | null;
  quantity: string | null;
  zone_id: string | null;
  extra_zone_ids: string | null;
  zone_ids?: string[];
  zone: { name: string }[] | null;
  notes: string | null;
  next_spray_date: string | null;
  next_spray_task_id: string | null;
  created_at: string | null;
};

export async function getPestControls(farmId: string): Promise<PestControlEntry[]> {
  const { data, error } = await supabase
    .from("pest_controls")
    .select("id, farm_id, date, product, target_pest, method, quantity, zone_id, extra_zone_ids, zone:zones(name), notes, next_spray_date, next_spray_task_id, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: false });

  if (error) throw new Error(`getPestControls failed: ${error.message}`);
  return withZoneIds((data ?? []) as PestControlEntry[]);
}

export type IncomePredictionRow = {
  id: string;
  farm_id: string;
  species: string;
  sort_order: number;
  y1_qty: string | null;  y1_income: number | null;
  y2_qty: string | null;  y2_income: number | null;
  y3_qty: string | null;  y3_income: number | null;
  y4_qty: string | null;  y4_income: number | null;
  y5_qty: string | null;  y5_income: number | null;
  y6_qty: string | null;  y6_income: number | null;
  y10_qty: string | null; y10_income: number | null;
  y15_qty: string | null; y15_income: number | null;
};

export async function getIncomePrediction(farmId: string): Promise<IncomePredictionRow[]> {
  const { data, error } = await supabase
    .from("income_prediction")
    .select("id, farm_id, species, sort_order, y1_qty, y1_income, y2_qty, y2_income, y3_qty, y3_income, y4_qty, y4_income, y5_qty, y5_income, y6_qty, y6_income, y10_qty, y10_income, y15_qty, y15_income")
    .eq("farm_id", farmId)
    .order("sort_order");
  if (error) throw new Error(`getIncomePrediction failed: ${error.message}`);
  return (data ?? []) as IncomePredictionRow[];
}

export type SeedlingEntry = {
  id: string;
  farm_id: string;
  type: string;
  date: string | null;
  plant: string;
  variety: string | null;
  quantity: string | null;
  germination: string | null;
  germination_date: string | null;
  healthy_seedlings: string | null;
  successional_sowing: string | null;
  yields: string | null;
  row_location: string | null;
  notes: string | null;
  transplanted: boolean | null;
  transplanted_at: string | null;
  created_at: string | null;
};

export async function getSeedlings(farmId: string): Promise<SeedlingEntry[]> {
  const { data, error } = await supabase
    .from("seedlings")
    .select("id, farm_id, type, date, plant, variety, quantity, germination, germination_date, healthy_seedlings, successional_sowing, yields, row_location, notes, transplanted, transplanted_at, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: true });

  if (error) throw new Error(`getSeedlings failed: ${error.message}`);
  return (data ?? []) as SeedlingEntry[];
}

export type HarvestEtaEntry = {
  id: string;
  farm_id: string;
  year: number;
  bed_name: string;
  zone_id: string | null;
  crop_id: string | null;
  zone: { name: string; code: string | null }[] | null;
  main_crop: string | null;
  expected_harvest_date: string | null;
  beneficial_companions: string | null;
  mar_expected: string | null;
  mar_actual: string | null;
  apr_expected: string | null;
  apr_actual: string | null;
  may_expected: string | null;
  may_actual: string | null;
  jun_expected: string | null;
  jun_actual: string | null;
  jul_expected: string | null;
  jul_actual: string | null;
  aug_expected: string | null;
  aug_actual: string | null;
  sep_expected: string | null;
  sep_actual: string | null;
  oct_expected: string | null;
  oct_actual: string | null;
  nov_expected: string | null;
  nov_actual: string | null;
  dec_expected: string | null;
  dec_actual: string | null;
  jan_expected: string | null;
  jan_actual: string | null;
  feb_expected: string | null;
  feb_actual: string | null;
  notes: string | null;
  created_at: string | null;
};

export async function getHarvestEta(farmId: string, years: number | number[]): Promise<HarvestEtaEntry[]> {
  const seasons = Array.isArray(years) ? years : [years];
  const { data, error } = await supabase
    .from("harvest_eta")
    .select("id, farm_id, year, bed_name, zone_id, crop_id, zone:zones(name, code), main_crop, expected_harvest_date, beneficial_companions, mar_expected, mar_actual, apr_expected, apr_actual, may_expected, may_actual, jun_expected, jun_actual, jul_expected, jul_actual, aug_expected, aug_actual, sep_expected, sep_actual, oct_expected, oct_actual, nov_expected, nov_actual, dec_expected, dec_actual, jan_expected, jan_actual, feb_expected, feb_actual, notes, created_at")
    .eq("farm_id", farmId)
    .in("year", seasons)
    .order("bed_name");

  if (error) throw new Error(`getHarvestEta failed: ${error.message}`);
  return (data ?? []) as HarvestEtaEntry[];
}

/* Harvest arithmetic lives in lib/harvest.ts so server-only code can import it
   without this module's browser Supabase client. Re-exported here so callers
   need not care which file it came from. */
export {
  HARVEST_MONTHS,
  harvestMonthYear,
  harvestSeasonYear,
  harvestMonthKeyFor,
  harvestMonthStartDate,
  seasonMonths,
  bedLabel,
  parseYieldKg,
  isStandingOrder,
  orderKg,
  isCountedCrop,
} from "./harvest";
export type { HarvestMonthKey, SeasonMonth, ParsedYield } from "./harvest";
import type { HarvestMonthKey, HarvestSplit, HarvestDestination } from "./harvest";

export type HarvestEstimateInput = {
  farmId: string;
  year: number;
  zoneId: string | null;
  bedName: string;
  monthKey: HarvestMonthKey;
  expected: string;
  cropId?: string | null;
  mainCrop?: string | null;
  expectedHarvestDate?: string | null;
};

/**
 * Add an estimated harvest to the harvest ETA sheet. The sheet is one row per
 * crop, so an estimate lands on that crop's row for the season when it already
 * exists and creates it otherwise. Rows with no crop behind them (the original
 * CSV import) are still matched by bed.
 */
export async function upsertHarvestEstimate(input: HarvestEstimateInput): Promise<void> {
  const { farmId, year, zoneId, bedName, monthKey, expected, cropId, mainCrop, expectedHarvestDate } = input;

  let query = supabase
    .from("harvest_eta")
    .select("id, main_crop, expected_harvest_date, crop_id")
    .eq("farm_id", farmId)
    .eq("year", year)
    .limit(1);
  if (cropId) query = query.eq("crop_id", cropId);
  else if (zoneId) query = query.eq("zone_id", zoneId);
  else query = query.eq("bed_name", bedName);

  const { data: existingRows, error: findErr } = await query;
  if (findErr) throw new Error(`upsertHarvestEstimate failed: ${findErr.message}`);
  const existing = (existingRows ?? [])[0] as unknown as Record<string, unknown> | undefined;

  if (!existing) {
    const payload: Record<string, unknown> = {
      farm_id: farmId,
      year,
      bed_name: bedName,
      zone_id: zoneId,
      crop_id: cropId ?? null,
      main_crop: mainCrop ?? null,
      expected_harvest_date: expectedHarvestDate ?? null,
      [`${monthKey}_expected`]: expected || null,
    };
    const { error } = await supabase.from("harvest_eta").insert(payload);
    if (error) throw new Error(`upsertHarvestEstimate failed: ${error.message}`);
    return;
  }

  const currentMain = ((existing.main_crop as string | null) ?? "").trim();
  const nextMain = (mainCrop ?? "").trim();
  let mergedMain = currentMain;
  if (nextMain && !currentMain.toLowerCase().includes(nextMain.toLowerCase())) {
    // A crop's own row just carries that crop's name; a shared bed row keeps
    // both, so a rotation doesn't erase what grew there earlier.
    mergedMain = cropId ? nextMain : currentMain ? `${currentMain} / ${nextMain}` : nextMain;
  }

  const patch: Record<string, unknown> = {
    [`${monthKey}_expected`]: expected || null,
  };
  if (mergedMain !== currentMain) patch.main_crop = mergedMain;
  if (!existing.expected_harvest_date && expectedHarvestDate) patch.expected_harvest_date = expectedHarvestDate;
  if (!existing.crop_id && cropId) patch.crop_id = cropId;

  const { error } = await supabase.from("harvest_eta").update(patch).eq("id", existing.id as string);
  if (error) throw new Error(`upsertHarvestEstimate failed: ${error.message}`);
}

/* ── Customers & orders ───────────────────────────────────────
   Orders are placed against a crop's expected harvest in a given month,
   either as a share of it or as a fixed weight. */

export type Customer = {
  id: string;
  farm_id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  /** The share this customer usually takes, offered when ticking crops. */
  default_share_pct: number | null;
  created_at: string | null;
};

export const ORDER_STATUSES = ["pending", "confirmed", "growing", "ready", "collected", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type CustomerOrder = {
  id: string;
  farm_id: string;
  customer_id: string;
  crop_id: string | null;
  season: number | null;
  month_key: HarvestMonthKey | null;
  share_pct: number | null;
  quantity_kg: number | null;
  price_per_kg: number | null;
  actual_quantity_kg: number | null;
  actual_price_per_kg: number | null;
  reservation_id: string | null;
  reservation_reference: string | null;
  status: string;
  notes: string | null;
  confirmed_at: string | null;
  ready_at: string | null;
  collected_at: string | null;
  cancelled_at: string | null;
  created_at: string | null;
};

export async function getCustomers(farmId: string): Promise<Customer[]> {
  /* Selected with * rather than by name so the page still loads on a database
     where a newer column has not been added yet; the field simply reads as
     undefined until the migration runs. */
  const { data, error } = await supabase
    .from("customers")
    .select("*")
    .eq("farm_id", farmId)
    .eq("is_active", true)
    .order("name");

  if (error) throw new Error(`getCustomers failed: ${error.message}`);
  return (data ?? []).map((row) => ({
    ...(row as Customer),
    default_share_pct: (row as Partial<Customer>).default_share_pct ?? null,
  }));
}

export async function getCustomerOrders(farmId: string): Promise<CustomerOrder[]> {
  const { data, error } = await supabase
    .from("customer_orders")
    .select("id, farm_id, customer_id, crop_id, season, month_key, share_pct, quantity_kg, price_per_kg, actual_quantity_kg, actual_price_per_kg, reservation_id, reservation_reference, status, notes, confirmed_at, ready_at, collected_at, cancelled_at, created_at")
    .eq("farm_id", farmId)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`getCustomerOrders failed: ${error.message}`);
  return (data ?? []) as CustomerOrder[];
}

export type WorkHoursEntry = {
  id: string;
  farm_id: string;
  date: string;
  worker_name: string;
  hours: number;
  role: string;
  notes: string | null;
  created_at: string | null;
};

export type WorkHoursMonth = { month: string; operational: number; manager: number; total: number; entries: number };

/* Hours per month for the whole history, fetched as three small columns in
   pages of 1000 so a long log stays quick and never hits the row cap. */
export async function getWorkHoursMonths(farmId: string): Promise<WorkHoursMonth[]> {
  const totals = new Map<string, WorkHoursMonth>();
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("work_hours")
      .select("date, hours, role")
      .eq("farm_id", farmId)
      .order("date", { ascending: false })
      .range(from, from + page - 1);
    if (error) throw new Error(`getWorkHoursMonths failed: ${error.message}`);
    const rows = (data ?? []) as { date: string | null; hours: number | null; role: string | null }[];
    for (const row of rows) {
      const month = row.date?.slice(0, 7);
      if (!month) continue;
      const cur = totals.get(month) ?? { month, operational: 0, manager: 0, total: 0, entries: 0 };
      const hours = Number(row.hours) || 0;
      if (row.role === "manager") cur.manager += hours;
      else cur.operational += hours;
      cur.total += hours;
      cur.entries += 1;
      totals.set(month, cur);
    }
    if (rows.length < page) break;
  }
  return Array.from(totals.values()).sort((a, b) => b.month.localeCompare(a.month));
}

/* Every entry in one month (YYYY-MM), newest first. */
export async function getWorkHoursForMonth(farmId: string, month: string): Promise<WorkHoursEntry[]> {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const { data, error } = await supabase
    .from("work_hours")
    .select("id, farm_id, date, worker_name, hours, role, notes, created_at")
    .eq("farm_id", farmId)
    .gte("date", start)
    .lt("date", next)
    .order("date", { ascending: false })
    .range(0, 4999);
  if (error) throw new Error(`getWorkHoursForMonth failed: ${error.message}`);
  return (data ?? []) as WorkHoursEntry[];
}

export async function getWorkHours(farmId: string): Promise<WorkHoursEntry[]> {
  const { data, error } = await supabase
    .from("work_hours")
    .select("id, farm_id, date, worker_name, hours, role, notes, created_at")
    .eq("farm_id", farmId)
    .order("date", { ascending: false });

  if (error) throw new Error(`getWorkHours failed: ${error.message}`);
  return (data ?? []) as WorkHoursEntry[];
}

export type HarvestLog = {
  id: string;
  farm_id: string;
  crop_id: string;
  zone_id: string | null;
  harvest_date: string;
  /** Weight in kilos; null when the harvest was only counted. */
  quantity_kg: number | null;
  /** Pieces picked (mangoes, watermelons); null when only weighed. */
  quantity_units: number | null;
  /** True when quantity_kg was estimated from the count, not weighed. */
  weight_estimated?: boolean | null;
  quality: string;
  notes: string | null;
  created_at: string | null;
  crop: { crop_name: string }[] | null;
  zone: { name: string }[] | null;
  /** Where the harvest went, in kilos per destination. Empty when not assigned. */
  splits: HarvestSplit[];
};

export async function getHarvestLogs(farmId: string): Promise<HarvestLog[]> {
  return withCacheFallback(
    `harvestLogs_${farmId}`,
    "harvestEta",
    async () => {
      const { data: harvests, error: harvestError } = await supabase
        .from("harvests")
        .select("id, farm_id, crop_id, zone_id, harvest_date, quantity_kg, quantity_units, weight_estimated, quality, notes, created_at")
        .eq("farm_id", farmId)
        .order("harvest_date", { ascending: false });

      if (harvestError) throw new Error(`getHarvestLogs failed: ${harvestError.message}`);
      if (!harvests?.length) return [];

      // Fetch crops and zones
      const cropIds = [...new Set(harvests.map(h => h.crop_id).filter(Boolean))];
      const zoneIds = [...new Set(harvests.map(h => h.zone_id).filter(Boolean))];

      let crops: Array<{id: string; crop_name: string}> = [];
      let zones: Array<{id: string; name: string}> = [];

      const { data: splitRows, error: splitError } = await supabase
        .from("harvest_splits")
        .select("harvest_id, destination, quantity_kg")
        .eq("farm_id", farmId);
      if (splitError) console.error("Failed to fetch harvest splits:", splitError);
      const splitMap = new Map<string, HarvestSplit[]>();
      for (const row of splitRows ?? []) {
        const list = splitMap.get(row.harvest_id) ?? [];
        list.push({ destination: row.destination as HarvestDestination, quantity_kg: Number(row.quantity_kg) });
        splitMap.set(row.harvest_id, list);
      }

      if (cropIds.length > 0) {
        const { data, error } = await supabase.from("crops").select("id, crop_name").in("id", cropIds);
        if (error) console.error("Failed to fetch crops:", error);
        crops = data ?? [];
      }

      if (zoneIds.length > 0) {
        const { data, error } = await supabase.from("zones").select("id, name").in("id", zoneIds);
        if (error) console.error("Failed to fetch zones:", error);
        zones = data ?? [];
      }

      // Map crops and zones to harvests
      const cropMap = new Map(crops.map(c => [c.id, c]));
      const zoneMap = new Map(zones.map(z => [z.id, z]));

      return harvests.map(h => ({
        ...h,
        crop: h.crop_id && cropMap.has(h.crop_id) ? [cropMap.get(h.crop_id)!] : null,
        zone: h.zone_id && zoneMap.has(h.zone_id) ? [zoneMap.get(h.zone_id)!] : null,
        splits: splitMap.get(h.id) ?? []
      })) as HarvestLog[];
    },
    farmId
  );
}

/**
 * Replace where a harvest went with these shares. Destinations left out (or
 * at 0 kg) are removed, so saving an empty list clears the harvest back to
 * "not assigned".
 */
export async function saveHarvestSplits(farmId: string, harvestId: string, splits: HarvestSplit[]): Promise<void> {
  const keep = splits.filter((s) => s.quantity_kg > 0);
  if (keep.length > 0) {
    const { error } = await supabase.from("harvest_splits").upsert(
      keep.map((s) => ({
        farm_id: farmId,
        harvest_id: harvestId,
        destination: s.destination,
        quantity_kg: s.quantity_kg,
        updated_at: new Date().toISOString(),
      })),
      { onConflict: "harvest_id,destination" }
    );
    if (error) throw new Error(`saveHarvestSplits failed: ${error.message}`);
  }
  let remove = supabase.from("harvest_splits").delete().eq("harvest_id", harvestId);
  if (keep.length > 0) remove = remove.not("destination", "in", `(${keep.map((s) => s.destination).join(",")})`);
  const { error: deleteError } = await remove;
  if (deleteError) throw new Error(`saveHarvestSplits failed: ${deleteError.message}`);
}
