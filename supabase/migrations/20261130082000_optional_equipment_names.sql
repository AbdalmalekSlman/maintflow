BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.equipment
  ALTER COLUMN name DROP NOT NULL,
  ALTER COLUMN asset_tag SET NOT NULL,
  ADD CONSTRAINT equipment_asset_tag_nonblank CHECK (asset_tag !~ '^[[:space:]]*$'),
  ADD CONSTRAINT equipment_name_nonblank CHECK (name !~ '^[[:space:]]*$');

CREATE FUNCTION public.normalize_equipment_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.name := NULLIF(pg_catalog.regexp_replace(NEW.name, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  NEW.asset_tag := pg_catalog.regexp_replace(NEW.asset_tag, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_equipment_identity() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER normalize_equipment_identity
BEFORE INSERT OR UPDATE OF name, asset_tag ON public.equipment
FOR EACH ROW EXECUTE FUNCTION public.normalize_equipment_identity();

COMMIT;
