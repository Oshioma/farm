-- Daily tasks. A repeating task is stored once as a series; each day gets its
-- own lunar_tasks row (linked by series_id) so it can be ticked off on its own
-- day. A pg_cron job adds the day's rows just after midnight farm time, and the
-- planner asks for today's rows on load in case the job has not run yet.
-- Editing a series changes it from today on; stopping it (active = false)
-- leaves the days already done as history.
CREATE TABLE IF NOT EXISTS lunar_task_series (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  farm_id UUID REFERENCES farms(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT,
  crop_or_activity TEXT,
  notes TEXT,
  assigned_to UUID,
  repeat TEXT NOT NULL DEFAULT 'daily' CHECK (repeat IN ('daily')),
  start_date DATE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lunar_task_series_farm_id ON lunar_task_series(farm_id);
CREATE INDEX IF NOT EXISTS idx_lunar_task_series_user_id ON lunar_task_series(user_id);

ALTER TABLE lunar_tasks ADD COLUMN IF NOT EXISTS series_id UUID REFERENCES lunar_task_series(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lunar_tasks_series_date_key ON lunar_tasks(series_id, date) WHERE series_id IS NOT NULL;

ALTER TABLE lunar_task_series ENABLE ROW LEVEL SECURITY;

-- Same access as lunar_tasks: your own, or any on a farm you belong to.
DROP POLICY IF EXISTS "Users can view their own or farm task series" ON lunar_task_series;
DROP POLICY IF EXISTS "Users can insert their own or farm task series" ON lunar_task_series;
DROP POLICY IF EXISTS "Users can update their own or farm task series" ON lunar_task_series;
DROP POLICY IF EXISTS "Users can delete their own or farm task series" ON lunar_task_series;

CREATE POLICY "Users can view their own or farm task series"
  ON lunar_task_series FOR SELECT
  USING (user_id = auth.uid() OR (farm_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM farm_members fm WHERE fm.farm_id = lunar_task_series.farm_id AND fm.profile_id = auth.uid())));

CREATE POLICY "Users can insert their own or farm task series"
  ON lunar_task_series FOR INSERT
  WITH CHECK (user_id = auth.uid() AND (farm_id IS NULL OR EXISTS (
    SELECT 1 FROM farm_members fm WHERE fm.farm_id = lunar_task_series.farm_id AND fm.profile_id = auth.uid())));

CREATE POLICY "Users can update their own or farm task series"
  ON lunar_task_series FOR UPDATE
  USING (user_id = auth.uid() OR (farm_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM farm_members fm WHERE fm.farm_id = lunar_task_series.farm_id AND fm.profile_id = auth.uid())))
  WITH CHECK (user_id = auth.uid() OR (farm_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM farm_members fm WHERE fm.farm_id = lunar_task_series.farm_id AND fm.profile_id = auth.uid())));

CREATE POLICY "Users can delete their own or farm task series"
  ON lunar_task_series FOR DELETE
  USING (user_id = auth.uid() OR (farm_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM farm_members fm WHERE fm.farm_id = lunar_task_series.farm_id AND fm.profile_id = auth.uid())));

DROP TRIGGER IF EXISTS trg_lunar_task_series_updated_at ON lunar_task_series;
CREATE TRIGGER trg_lunar_task_series_updated_at
  BEFORE UPDATE ON lunar_task_series
  FOR EACH ROW EXECUTE FUNCTION set_lunar_updated_at();

-- The day's copy of a daily task is not news: only the first day (added by
-- the person creating it) notifies the farm. The copies made here set this
-- flag so notify_task_event stays quiet.
CREATE OR REPLACE FUNCTION notify_task_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_link text;
BEGIN
  IF current_setting('app.quiet_task_copies', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'lunar_tasks' THEN
    v_link := '/lunar-planner?task=' || NEW.id;
  ELSE
    v_link := '/farm?task=' || NEW.id;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.farm_id IS NOT NULL THEN
      PERFORM notify_shared_task(NEW.farm_id, NEW.title, NEW.assigned_to, auth.uid(), v_link);
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.farm_id IS NOT NULL
       AND NEW.assigned_to IS NOT NULL
       AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
      PERFORM notify_shared_task(NEW.farm_id, NEW.title, NEW.assigned_to, auth.uid(), v_link);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Adds the day's copy of every active daily task that has started. Called by
-- the cron job (no user: every series) and by the planner on load (a user:
-- only the series they can see). Safe to call repeatedly.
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

  INSERT INTO lunar_tasks (user_id, farm_id, date, title, category, crop_or_activity, notes, assigned_to, status, series_id)
  SELECT s.user_id, s.farm_id, p_date, s.title, s.category, s.crop_or_activity, s.notes, s.assigned_to, 'planned', s.id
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

REVOKE ALL ON FUNCTION add_daily_task_copies(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION add_daily_task_copies(date) TO authenticated;

-- 21:01 UTC is 00:01 in Zanzibar (EAT, UTC+3).
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'add-daily-task-copies';
SELECT cron.schedule('add-daily-task-copies', '1 21 * * *', $$SELECT public.add_daily_task_copies()$$);
