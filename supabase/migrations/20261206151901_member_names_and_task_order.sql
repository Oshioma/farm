-- First names for farm members. Each person sets their own name in Settings
-- (profiles.full_name); profiles stay private to their owner, so farm members
-- see each other's names only through this function, and only for farms they
-- belong to.
CREATE OR REPLACE FUNCTION farm_member_names(p_farm_id uuid)
RETURNS TABLE (profile_id uuid, full_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT fm.profile_id, nullif(trim(p.full_name), '')
  FROM farm_members fm
  JOIN profiles p ON p.id = fm.profile_id
  WHERE fm.farm_id = p_farm_id
    AND EXISTS (
      SELECT 1 FROM farm_members me
      WHERE me.farm_id = p_farm_id AND me.profile_id = auth.uid()
    );
$$;

REVOKE ALL ON FUNCTION farm_member_names(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION farm_member_names(uuid) TO authenticated;

-- Planner tasks keep the order people drag them into within a day. Tasks never
-- dragged (null) follow, oldest first.
ALTER TABLE lunar_tasks ADD COLUMN IF NOT EXISTS sort_order INTEGER;
