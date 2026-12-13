import { describe, expect, it } from 'vitest';
import { fetchPublicProperty, publicPropertyUrl } from './publicProperty';

describe('fetchPublicProperty', () => {
  it('asks with a plain GET and no headers, so no preflight and no POST', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ source: 'external', property: { id: 'a' } }));
    }) as unknown as typeof fetch;

    const data = await fetchPublicProperty('a b/c', fake);
    expect(data?.source).toBe('external');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(publicPropertyUrl('a b/c'));
    expect(calls[0].url).toMatch(/get-public-property\?id=a%20b%2Fc$/);
    expect(calls[0].init).toBeUndefined();
  });

  it('gives null for a missing listing, an error body or a failed call', async () => {
    const answer = (body: string, status = 200) =>
      (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await fetchPublicProperty('x', answer(JSON.stringify({ error: 'not_found' }), 404))).toBeNull();
    expect(await fetchPublicProperty('x', answer(JSON.stringify({ error: 'boom' })))).toBeNull();
    expect(await fetchPublicProperty('x', answer('not json'))).toBeNull();
    const down = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
    expect(await fetchPublicProperty('x', down)).toBeNull();
  });
});
