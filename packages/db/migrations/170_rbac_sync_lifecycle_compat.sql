-- 170: allow the exchange-owned legacy synchronizers to maintain their shadow rows.

BEGIN;

CREATE OR REPLACE FUNCTION app.guard_rbac_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  actor_id uuid := app.current_user();
  actor_kind text := app.actor_kind();
  old_row jsonb;
  new_row jsonb;
  source_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    new_row := to_jsonb(NEW);
    source_kind := new_row ->> 'source_kind';
    IF TG_TABLE_NAME = 'staff_responsibilities'
       AND (actor_kind = 'system' OR current_user = 'medveris_exchange')
       AND NEW.status = 'shadow'
       AND source_kind IN ('legacy_membership', 'legacy_role_grant') THEN
      RETURN NEW;
    END IF;
    IF actor_kind <> 'staff'
       OR NEW.status <> 'requested'
       OR NEW.requested_by IS DISTINCT FROM actor_id
       OR (TG_TABLE_NAME = 'staff_responsibilities' AND source_kind <> 'manual')
       OR length(btrim(NEW.request_reason)) < 10 THEN
      RAISE EXCEPTION 'RBAC records must be created as a self-attributed manual request'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  old_row := to_jsonb(OLD);
  new_row := to_jsonb(NEW);
  source_kind := old_row ->> 'source_kind';

  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND current_user = 'medveris_exchange'
     AND source_kind IN ('legacy_membership', 'legacy_role_grant')
     AND NEW.status IN ('shadow', 'expired') THEN
    RETURN NEW;
  END IF;

  IF actor_kind = 'system'
     AND NEW.status = 'expired'
     AND OLD.status IN ('requested', 'approved', 'shadow')
     AND NEW.expired_at IS NOT NULL
     AND (old_row - ARRAY['status', 'expired_at', 'updated_at']) =
         (new_row - ARRAY['status', 'expired_at', 'updated_at']) THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND source_kind IN ('legacy_membership', 'legacy_role_grant')
     AND pg_trigger_depth() > 1
     AND NEW.status IN ('shadow', 'expired') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND source_kind IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'Legacy shadow rows can only be changed by source synchronization'
      USING ERRCODE = '42501';
  END IF;

  IF actor_kind <> 'staff'
     OR (old_row - ARRAY[
       'status', 'approved_by', 'approved_at', 'approval_reason',
       'rejected_by', 'rejected_at', 'rejection_reason',
       'revoked_by', 'revoked_at', 'revoke_reason', 'expired_at', 'updated_at'
     ]) IS DISTINCT FROM (new_row - ARRAY[
       'status', 'approved_by', 'approved_at', 'approval_reason',
       'rejected_by', 'rejected_at', 'rejection_reason',
       'revoked_by', 'revoked_at', 'revoke_reason', 'expired_at', 'updated_at'
     ]) THEN
    RAISE EXCEPTION 'RBAC request details are immutable after creation'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'requested' AND NEW.status = 'approved'
     AND NEW.approved_by = actor_id
     AND NEW.approved_by <> NEW.requested_by
     AND NEW.approved_at IS NOT NULL
     AND length(btrim(NEW.approval_reason)) >= 10 THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'requested' AND NEW.status = 'rejected'
     AND NEW.rejected_by = actor_id
     AND NEW.rejected_by <> NEW.requested_by
     AND NEW.rejected_at IS NOT NULL
     AND length(btrim(NEW.rejection_reason)) >= 10 THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('requested', 'approved') AND NEW.status = 'revoked'
     AND NEW.revoked_by = actor_id
     AND NEW.revoked_at IS NOT NULL
     AND length(btrim(NEW.revoke_reason)) >= 10 THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid RBAC lifecycle transition'
    USING ERRCODE = '23514';
END
$function$;
REVOKE ALL ON FUNCTION app.guard_rbac_lifecycle() FROM PUBLIC;

COMMIT;
