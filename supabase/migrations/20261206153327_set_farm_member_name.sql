-- Managers can set the name of anyone on their farm (people often never fill
-- it in themselves). It is the same name people set for themselves in
-- Settings (profiles.full_name), so whoever saves last wins.
CREATE OR REPLACE FUNCTION set_farm_member_name(p_farm_id uuid, p_profile_id uuid, p_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name text := nullif(trim(p_name), '');
BEGIN
  IF NOT is_farm_manager(p_farm_id) THEN
    RAISE EXCEPTION 'Only farm managers can set names' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM farm_members WHERE farm_id = p_farm_id AND profile_id = p_profile_id) THEN
    RAISE EXCEPTION 'That person is not on this farm' USING ERRCODE = '42501';
  END IF;
  IF v_name IS NOT NULL AND length(v_name) > 60 THEN
    RAISE EXCEPTION 'Name is too long' USING ERRCODE = '22001';
  END IF;

  UPDATE profiles SET full_name = v_name, updated_at = now() WHERE id = p_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION set_farm_member_name(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_farm_member_name(uuid, uuid, text) TO authenticated;
