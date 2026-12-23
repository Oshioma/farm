-- Photo storage was open to everyone: one policy, "Allow all storage access",
-- let anybody upload, replace or delete any photo without signing in.
--
-- Now only signed-in, active members of a farm can add, change or delete that
-- farm's photos. Every upload in the app goes to plant-images/<farm id>/…, so
-- the first folder says whose photo it is.
--
-- The bucket stays public: photos still open from their web address for
-- everybody (shop pages, SOPs), which does not go through these policies.
-- Applied by hand on 2026-12-23, while the migrations workflow was broken.
DROP POLICY IF EXISTS "Allow all storage access" ON storage.objects;

DROP POLICY IF EXISTS "Farm members manage their farm photos" ON storage.objects;
CREATE POLICY "Farm members manage their farm photos"
  ON storage.objects FOR ALL TO authenticated
  USING (
    bucket_id = 'plant-images'
    AND (storage.foldername(objects.name))[1] IN (
      SELECT fm.farm_id::text FROM public.farm_members fm
      WHERE fm.profile_id = auth.uid() AND fm.is_active
    )
  )
  WITH CHECK (
    bucket_id = 'plant-images'
    AND (storage.foldername(objects.name))[1] IN (
      SELECT fm.farm_id::text FROM public.farm_members fm
      WHERE fm.profile_id = auth.uid() AND fm.is_active
    )
  );
