// One listing, for the public listing page.
//
// A plain GET with no headers, not supabase.functions.invoke: invoke POSTs,
// and Lovable's crawler renderer - what search engines and AI bots get when
// they open /property/<id> - never sends that POST, so every listing rendered
// for them as "Property Not Found". A GET with no custom headers needs no
// preflight either. get-public-property is public (verify_jwt = false) and
// strips agent contacts itself (invariant 4).
export const PUBLIC_PROPERTY_URL = 'https://gbgrwjdmytaksrztcyzs.supabase.co/functions/v1/get-public-property';

export function publicPropertyUrl(id: string): string {
  return `${PUBLIC_PROPERTY_URL}?id=${encodeURIComponent(id)}`;
}

/** The function's JSON, or null when the listing is gone or the call failed. */
export async function fetchPublicProperty(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, any> | null> {
  try {
    const res = await fetchImpl(publicPropertyUrl(id));
    if (!res.ok) return null;
    const data = await res.json();
    return data && !data.error ? data : null;
  } catch {
    return null;
  }
}
