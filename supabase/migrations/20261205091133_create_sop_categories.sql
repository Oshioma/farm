-- SOP categories. Each farm keeps its own list (managers add, rename and
-- remove them on the Systems page); an SOP points at one category, or none.
-- Removing a category leaves its SOPs uncategorised rather than deleting them.
CREATE TABLE IF NOT EXISTS sop_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id UUID NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS sop_categories_farm_name_key ON sop_categories(farm_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_sop_categories_farm_id ON sop_categories(farm_id);

ALTER TABLE system_docs ADD COLUMN IF NOT EXISTS sop_category_id UUID REFERENCES sop_categories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_system_docs_sop_category_id ON system_docs(sop_category_id);

ALTER TABLE sop_categories ENABLE ROW LEVEL SECURITY;

-- Everyone on the farm sees the categories; only managers change them,
-- the same as the SOPs themselves.
DROP POLICY IF EXISTS "Members can view sop categories" ON sop_categories;
DROP POLICY IF EXISTS "Managers can add sop categories" ON sop_categories;
DROP POLICY IF EXISTS "Managers can update sop categories" ON sop_categories;
DROP POLICY IF EXISTS "Managers can delete sop categories" ON sop_categories;

CREATE POLICY "Members can view sop categories"
  ON sop_categories FOR SELECT
  USING (farm_id IN (SELECT farm_id FROM farm_members WHERE profile_id = auth.uid()));

CREATE POLICY "Managers can add sop categories"
  ON sop_categories FOR INSERT
  WITH CHECK (is_farm_manager(farm_id));

CREATE POLICY "Managers can update sop categories"
  ON sop_categories FOR UPDATE
  USING (is_farm_manager(farm_id)) WITH CHECK (is_farm_manager(farm_id));

CREATE POLICY "Managers can delete sop categories"
  ON sop_categories FOR DELETE
  USING (is_farm_manager(farm_id));

-- Starter list. Runs as definer because a new farm has no manager row yet
-- when its insert trigger fires.
CREATE OR REPLACE FUNCTION seed_sop_categories(fid uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO sop_categories (farm_id, name, sort_order)
  SELECT fid, c.name, c.ord
  FROM (VALUES
    ('Fertilisers & Ferments', 1),
    ('Soil, Compost & Mulch', 2),
    ('Watering & Irrigation', 3),
    ('Pest & Disease Control', 4),
    ('Planting & Crop Care', 5),
    ('Harvest & Post-harvest', 6),
    ('Equipment & Vehicles', 7),
    ('Health, Safety & Hygiene', 8),
    ('Staff & Daily Routines', 9)
  ) AS c(name, ord)
  ON CONFLICT DO NOTHING;
$$;

REVOKE ALL ON FUNCTION seed_sop_categories(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION seed_sop_categories_for_new_farm()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM seed_sop_categories(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS farms_seed_sop_categories ON farms;
CREATE TRIGGER farms_seed_sop_categories
  AFTER INSERT ON farms
  FOR EACH ROW EXECUTE FUNCTION seed_sop_categories_for_new_farm();

-- Existing farms that have no categories yet get the starter list.
SELECT seed_sop_categories(f.id)
FROM farms f
WHERE NOT EXISTS (SELECT 1 FROM sop_categories c WHERE c.farm_id = f.id);
