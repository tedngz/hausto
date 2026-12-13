// IndexNow submission. Runs daily on pg_cron (migration
// 20261213100000_indexnow.sql), with the cron secret.
//
// The sitemap is written when the renter SPA is published, so a listing
// crawled since then is in no sitemap until the next publish. This tells
// IndexNow (Bing, and the engines that share its submissions) about every HCMC
// listing that appeared or went away since the last successful run, so it is
// recrawled within hours. Rules and the key are in _shared/indexnow.ts.
//
// POST {}                 listings added or removed since the last run
// POST {"all": true}      the home page, /hub and every live HCMC listing
// POST {"dryRun": true}   either of the above, reporting the URLs, sending nothing
//
// Each run that sends is logged in indexnow_runs; the next run's window starts
// where the last successful one did.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import {
  accepted,
  INDEXNOW_ENDPOINT,
  listingUrls,
  payloads,
  SITE,
  STATIC_ROUTES,
  windowStart,
} from '../_shared/indexnow.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PAGE = 1000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

/**
 * Ids of public HCMC listings, every page of them: all live ones, or with
 * `since`, those that went live or went away since then - both are pages
 * whose answer changed.
 */
async function listingIds(db: SupabaseClient, since: string | null): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db.from('external_properties').select('id').eq('city', 'ho_chi_minh').eq('raw_only', false);
    q = since
      ? q.or(`and(is_active.eq.true,created_at.gte.${since}),deactivated_at.gte.${since}`)
      : q.eq('is_active', true);
    const { data, error } = await q.order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) ids.push(r.id as string);
    if (!data || data.length < PAGE) return ids;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);

  const db = createClient(SUPABASE_URL, SERVICE_ROLE);

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const cronSecret = req.headers.get('x-cron-secret') || '';
  let authorized = token === SERVICE_ROLE;
  if (!authorized && cronSecret) {
    const { data } = await db.rpc('verify_cron_secret', { _token: cronSecret });
    authorized = data === true;
  }
  if (!authorized) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => ({}));
  const all = body?.all === true;
  const dryRun = body?.dryRun === true;
  const now = new Date();

  try {
    let urls: string[];
    let since: string | null = null;
    if (all) {
      const ids = await listingIds(db, null);
      urls = [...STATIC_ROUTES.map((r) => (r === '/' ? `${SITE}/` : `${SITE}${r}`)), ...listingUrls(ids)];
    } else {
      const { data: last } = await db
        .from('indexnow_runs')
        .select('ran_at')
        .eq('ok', true)
        .order('ran_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      since = windowStart(last?.ran_at, now).toISOString();
      const ids = await listingIds(db, since);
      urls = listingUrls(ids);
    }

    const batches = payloads(urls);
    const total = batches.reduce((n, p) => n + p.urlList.length, 0);
    if (dryRun) return json({ dryRun: true, mode: all ? 'all' : 'changed', since, count: total, urls: batches.flatMap((p) => p.urlList) });

    let status = 0;
    let detail = '';
    let ok = true;
    for (const payload of batches) {
      const res = await fetch(INDEXNOW_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
      });
      status = res.status;
      detail = (await res.text().catch(() => '')).slice(0, 500);
      if (!accepted(res.status)) {
        ok = false;
        break;
      }
    }

    // A run with nothing to send still succeeded, so the next window starts here.
    await db.from('indexnow_runs').insert({
      ran_at: now.toISOString(),
      mode: all ? 'all' : 'changed',
      url_count: total,
      status_code: batches.length ? status : null,
      ok,
      detail: detail || null,
    });
    console.log(`[indexnow-submit] ${all ? 'all' : `since ${since}`}: ${total} URLs, ${batches.length ? status : 'nothing to send'}${ok ? '' : ` FAILED ${detail}`}`);
    return json({ ok, mode: all ? 'all' : 'changed', since, count: total, status: batches.length ? status : null, detail: detail || undefined }, ok ? 200 : 502);
  } catch (e) {
    console.error('[indexnow-submit]', (e as Error).message);
    return json({ error: (e as Error).message }, 500);
  }
});
