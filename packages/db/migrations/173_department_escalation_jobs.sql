-- 173: read-only access and event writing for the scheduled department escalation sweep.
--
-- The sweep runs as the `system` actor: it reads open requests whose due time has arrived and
-- appends one `escalated` event per request/due date. It never updates the request row, so no
-- UPDATE grant is needed and the request version stays under clinical control.

BEGIN;

GRANT SELECT ON public.department_requests TO medveris_jobs;
-- SELECT is needed to keep the escalation idempotent per request/due date; the event table stays
-- append-only for this role (no UPDATE/DELETE grant) and the immutability trigger still applies.
GRANT SELECT, INSERT ON public.department_request_events TO medveris_jobs;

COMMIT;
