-- Planner tasks can point at the SOPs to follow (system_docs rows, usually
-- category 'sop'). A task can have several, so they are a list of ids; an SOP
-- that is later deleted simply stops showing on its tasks.
ALTER TABLE lunar_tasks ADD COLUMN IF NOT EXISTS sop_ids UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE lunar_task_series ADD COLUMN IF NOT EXISTS sop_ids UUID[] NOT NULL DEFAULT '{}';

-- Daily copies carry the series' SOPs too. Otherwise unchanged.
CREATE OR REPLACE FUNCTION add_daily_task_copies(p_date date DEFAULT (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
BEGIN
  -- Users may only fill in today or tomorrow (time zones differ), never the past.
  IF v_uid IS NOT NULL AND (p_date < current_date - 1 OR p_date > current_date + 1) THEN
    RETURN 0;
  END IF;

  PERFORM set_config('app.quiet_task_copies', 'on', true);

  INSERT INTO lunar_tasks (user_id, farm_id, date, title, category, crop_or_activity, notes, assigned_to, status, series_id, sop_ids)
  SELECT s.user_id, s.farm_id, p_date, s.title, s.category, s.crop_or_activity, s.notes, s.assigned_to, 'planned', s.id, s.sop_ids
  FROM lunar_task_series s
  WHERE s.active
    AND s.start_date <= p_date
    AND (
      v_uid IS NULL
      OR s.user_id = v_uid
      OR (s.farm_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM farm_members fm WHERE fm.farm_id = s.farm_id AND fm.profile_id = v_uid))
    )
  ON CONFLICT (series_id, date) WHERE series_id IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.quiet_task_copies', 'off', true);
  RETURN v_count;
END;
$$;
