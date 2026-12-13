import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const stripContact = <T extends Record<string, unknown>>(row: T, keys: string[]): T => {
  const out: Record<string, unknown> = { ...row };
  for (const k of keys) out[k] = null;
  return out as T;
};

/**
 * The preflight answer. Lovable's crawler renderer - what search and AI bots
 * get for /property/<id> - adds a header of its own to every request, so even
 * a bare GET is preflighted, and with only the four headers above allowed the
 * browser refused the call and every listing rendered for the bots as
 * "Property Not Found" (2026-12-13). This function is public, read-only and
 * sends no credentials, so it allows whatever headers the preflight asks for.
 */
function preflight(req: Request): Response {
  const asked = req.headers.get('access-control-request-headers');
  return new Response('ok', {
    headers: {
      ...corsHeaders,
      'Access-Control-Allow-Headers': asked || corsHeaders['Access-Control-Allow-Headers'],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
      Vary: 'Access-Control-Request-Headers',
    },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight(req);

  try {
    // GET ?id= is what the listing page uses (fetchPublicProperty). POST with
    // a JSON body stays for the other callers.
    const id = req.method === 'GET'
      ? new URL(req.url).searchParams.get('id')
      : (await req.json())?.id;
    if (!id || typeof id !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing id' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    // No caller gets an agent's contact or the original listing from here,
    // signed in or not. A signed-in renter reads a crawled ad's number through
    // `reveal_listing_contact`, which logs the look-up; this says only whether
    // there is one (SPEC §6). This reads with the service role, which bypasses
    // the column grants, so the strip below is the whole guarantee.
    const db = createClient(supabaseUrl, serviceKey);

    // Both tables at once; an internal listing still wins. One after the
    // other cost a round trip, and the listing page's data has to land
    // before Lovable's crawler renderer takes its snapshot (about 1.8s in).
    const [{ data: property }, { data: ext }] = await Promise.all([
      db
        .from('properties')
        .select('*')
        .eq('id', id)
        .eq('is_active', true)
        .gte('last_activated_at', new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString())
        .maybeSingle(),
      db
        .from('external_properties')
        .select('*')
        .eq('id', id)
        .eq('is_active', true)
        .eq('raw_only', false)
        .maybeSingle(),
    ]);

    if (property) {
      const { data: realtor } = await db
        .from('profiles')
        .select('id, name, avatar_url, bio')
        .eq('id', (property as any).realtor_id)
        .maybeSingle();

      const payload: any = {
        source: 'internal',
        property: stripContact(property as Record<string, unknown>, [
          'property_source_provider_name',
          'property_source_provider_phone',
          'property_source_link',
        ]),
        // Kept in the shape callers read, with the contact fields empty.
        realtor: realtor ? { ...realtor, phone: null, email: null } : null,
      };
      return new Response(JSON.stringify(payload), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fallback: external_properties

    if (ext) {
      const property = {
        // contact_phone_e164 is the same number normalised, and
        // source_agent_id is the agent's profile on the marketplace.
        ...stripContact(ext as Record<string, unknown>, [
          'contact_name',
          'contact_phone',
          'contact_phone_e164',
          'source_url',
          'source_agent_id',
        ]),
        has_agent_number: (ext as { contact_phone_e164?: string | null }).contact_phone_e164 != null,
        // Crawler scratch space - never part of the public payload.
        raw_data: undefined,
      };
      const payload: any = { source: 'external', property };
      return new Response(JSON.stringify(payload), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('get-public-property error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
