-- Repeating tasks can now be weekly or monthly as well as daily.
--   weekly:  on the weekday of start_date (start on a Monday -> every Monday)
--   monthly: on start_date's day of the month; a 31st falls on the last day
--            of shorter months
ALTER TABLE lunar_task_series DROP CONSTRAINT IF EXISTS lunar_task_series_repeat_check;
ALTER TABLE lunar_task_series ADD CONSTRAINT lunar_task_series_repeat_check
  CHECK (repeat IN ('daily', 'weekly', 'monthly'));

-- Whether a repeating task falls on a given date.
CREATE OR REPLACE FUNCTION task_repeats_on(p_repeat text, p_start date, p_date date)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_date >= p_start AND CASE p_repeat
    WHEN 'daily' THEN true
    WHEN 'weekly' THEN extract(isodow FROM p_date) = extract(isodow FROM p_start)
    WHEN 'monthly' THEN extract(day FROM p_date) = least(
      extract(day FROM p_start),
      extract(day FROM (date_trunc('month', p_date) + interval '1 month - 1 day'))
    )
    ELSE false
  END;
$$;

-- Same job as before (name kept so the cron entry still works), now adding
-- the day's copy only for tasks that fall on that day.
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
    AND task_repeats_on(s.repeat, s.start_date, p_date)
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
