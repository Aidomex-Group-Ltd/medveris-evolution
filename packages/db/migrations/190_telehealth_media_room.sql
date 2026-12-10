-- 190: video consultation rooms (HMS parity).
--
-- Each telehealth session gets one unguessable Jitsi room name (128 random bits), assigned by the
-- API when consent is recorded or at first join. The room name is the only secret in the join link,
-- so it is unique and never reused.

BEGIN;

ALTER TABLE public.telehealth_sessions ADD COLUMN media_room text CHECK (media_room IS NULL OR media_room ~ '^MedverisConsult[0-9a-f]{32,}$');
ALTER TABLE public.telehealth_sessions ADD COLUMN media_provider text CHECK (media_provider IS NULL OR media_provider = 'jitsi');
CREATE UNIQUE INDEX telehealth_sessions_media_room_key ON public.telehealth_sessions (media_room) WHERE media_room IS NOT NULL;

COMMIT;
