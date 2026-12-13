-- IndexNow: a daily submission of HCMC listings added or removed, so Bing
-- (and the engines sharing IndexNow submissions) recrawl them within hours.
-- The sitemap is only rewritten when the renter SPA is published, so without
-- this a new listing waits for the next publish to be in any sitemap.
--
-- The indexnow-submit function does the sending; this is its run log and its
-- schedule. Each run's window starts where the last successful run started.

CREATE TABLE IF NOT EXISTS public.indexnow_runs (
  id bigserial PRIMARY KEY,
  ran_at timestamptz NOT NULL,
  mode text NOT NULL CHECK (mode IN ('changed', 'all')),
  url_count integer NOT NULL,
  status_code integer,
  ok boolean NOT NULL,
  detail text
);

CREATE INDEX IF NOT EXISTS indexnow_runs_ok_ran_at ON public.indexnow_runs (ran_at DESC) WHERE ok;

-- Service role only: no policies.
ALTER TABLE public.indexnow_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.indexnow_runs FROM anon, authenticated;

-- Daily at 04:37 Ho Chi Minh City, after the overnight dedupe and expiry jobs.
DO $$
BEGIN
  PERFORM cron.schedule(
    'indexnow-submit',
    '37 21 * * *',
    $cmd$
  SELECT net.http_post(
    url := 'https://gbgrwjdmytaksrztcyzs.supabase.co/functions/v1/indexnow-submit',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $cmd$
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'indexnow-submit cron not scheduled: %', SQLERRM;
END $$;
