// One listing, for the public listing page.
//
// Lovable's crawler renderer - what search engines and AI bots get when they
// open /property/<id> - snapshots the page about 1.8s after it starts, and
// whatever has not arrived by then is not in the copy they read. A request
// started by this page once it mounted landed just after that, so index.html
// starts it while the app is still downloading (window.__haustoListing) and
// this picks that up. Same URL in both places.
//
// get-public-property is public (verify_jwt = false), answers any preflight,
// and strips agent contacts itself (invariant 4).
export const PUBLIC_PROPERTY_URL = 'https://gbgrwjdmytaksrztcyzs.supabase.co/functions/v1/get-public-property';

export function publicPropertyUrl(id: string): string {
  return `${PUBLIC_PROPERTY_URL}?id=${encodeURIComponent(id)}`;
}

type Payload = Record<string, any>;

/** What the inline script in index.html leaves for the listing it was opened on. */
interface EarlyListing {
  id: string;
  data: Promise<Payload | null>;
}

declare global {
  interface Window {
    __haustoListing?: EarlyListing;
  }
}

function usable(data: unknown): Payload | null {
  return data && typeof data === 'object' && !(data as Payload).error ? (data as Payload) : null;
}

/**
 * The request index.html started for this listing, taken once: a later visit
 * to the same listing in this tab asks afresh. Null when there is none for
 * this id.
 */
function takeEarly(id: string, w: { __haustoListing?: EarlyListing } | undefined): Promise<Payload | null> | null {
  const early = w?.__haustoListing;
  if (!early || early.id !== id) return null;
  delete w!.__haustoListing;
  return early.data;
}

/** The function's JSON, or null when the listing is gone or the call failed. */
export async function fetchPublicProperty(
  id: string,
  fetchImpl: typeof fetch = fetch,
  w: { __haustoListing?: EarlyListing } | undefined = typeof window === 'undefined' ? undefined : window,
): Promise<Payload | null> {
  const early = takeEarly(id, w);
  if (early) {
    const data = usable(await early.catch(() => null));
    if (data) return data;
    // The early request failed: ask once more, the ordinary way.
  }
  try {
    const res = await fetchImpl(publicPropertyUrl(id));
    if (!res.ok) return null;
    return usable(await res.json());
  } catch {
    return null;
  }
}
