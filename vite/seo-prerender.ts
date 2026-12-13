/**
 * Build-time crawler copy for the home page, and the sitemap.
 *
 * Lovable renders every page on request for *verified* crawlers - Google,
 * Bing, and the AI search bots of ChatGPT, Claude, Perplexity and Gemini - so
 * /hub and each /property/<id> reach them rendered, with no help from here.
 * This once wrote hub.html and property/<id>.html as well, but Lovable's host
 * serves those only at their .html addresses, never at /hub or
 * /property/<id>, so they reached nobody and were dropped (2026-12-13).
 *
 * What is left:
 * - index.html carries the home page's content inside #root, for crawlers
 *   that are not on Lovable's verified list and read the HTML as sent.
 *   Nothing changes for people: the copy is hidden the moment the page's
 *   first script runs (the `hausto-js` class below), and React's createRoot
 *   replaces it on mount.
 * - sitemap.xml lists the home page, /hub, /terms, /privacy and every live
 *   HCMC listing - the one place crawlers can find them all.
 *
 * Listings come from `public-property-search`, the same public contract the
 * llms.txt and the WhatsApp agent use, so nothing here can carry what that
 * function withholds (invariant 4: no agent numbers, `source_url` null).
 *
 * It must never break a build. The renter SPA publishes from Lovable, whose
 * build may have no network: if the API cannot be reached, the home page is
 * written from static copy, the sitemap lists no listings, and the build goes
 * on. Both are as fresh as the last publish.
 *
 * Env:
 *   SEO_PRERENDER=off            skip entirely
 *   SEO_PRERENDER_FIXTURE=path   read listings from a JSON file (tests, offline)
 *   SEO_PRERENDER_MAX=n          cap on listings read (default 1500)
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

export const SITE = 'https://www.hausto.com';
const SEARCH_URL = 'https://gbgrwjdmytaksrztcyzs.supabase.co/functions/v1/public-property-search';
const PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 12_000;
const FETCH_BUDGET_MS = 90_000;

/** The fields of a `public-property-search` result this file reads. */
export interface Listing {
  id: string;
  title: string | null;
  url?: string;
  location: string | null;
  price_vnd: number | null;
  price_usd: number | null;
  rooms: string | number | null;
  size: string | number | null;
  style_tags?: string[];
  highlights?: string[];
  amenities?: string[];
  description: string | null;
  images?: string[];
  listed_at?: string | null;
  crawled_at?: string | null;
  last_verified_at?: string | null;
}

export interface SearchStats {
  verified_last_7_days?: number;
  total_active_listings?: number;
}

export interface Page {
  /** Path with a leading slash, no trailing slash except "/". */
  route: string;
  title: string;
  description: string;
  /** HTML placed inside #root. */
  body: string;
  jsonLd?: object[];
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: number;
  lastmod?: string;
}

// ---------------------------------------------------------------------------
// Formatting

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `15.000.000 ₫`, the house format (CLAUDE.md, Conventions). */
export function formatVnd(n: number): string {
  return `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')} ₫`;
}

function rent(l: Listing): string | null {
  if (!l.price_vnd || l.price_vnd <= 0) return null;
  const usd = l.price_usd ? ` (about USD ${l.price_usd.toLocaleString('en-US')})` : '';
  return `${formatVnd(l.price_vnd)} a month${usd}`;
}

function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Phone-shaped text, in the patterns `_shared/viewing/privacy.ts` checks for:
 * a Vietnamese mobile in any written shape, or any number with a country code.
 * Live listings carry none today (the crawlers mask them), but this HTML sits
 * in crawler caches long after a publish, so it is masked here as well
 * (invariant 4: a number on a listing is for the renter who chose to call).
 */
const PHONE_VN = /(?<!\d)(?:\+?84|0)[\s.-]?[35789](?:[\s.-]?\d){8}(?!\d)/g;
const PHONE_INTL = /(?<![\d.,])(?:\+|00)[1-9](?:[\s.-]?\d){6,14}(?!\d)/g;

export function maskPhones(s: string): string {
  return s.replace(PHONE_VN, '[number hidden]').replace(PHONE_INTL, '[number hidden]');
}

/** Dashes only - the house style has no em dash in anything a user reads. */
function plain(s: string | null | undefined): string {
  return maskPhones((s ?? '').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim());
}

/** HCMC's named (unnumbered) districts, as listings spell them without accents. */
const NAMED_DISTRICTS = [
  'Binh Thanh', 'Phu Nhuan', 'Tan Binh', 'Tan Phu', 'Go Vap', 'Binh Tan', 'Thu Duc',
  'Binh Chanh', 'Nha Be', 'Hoc Mon', 'Cu Chi', 'Can Gio',
];

/**
 * Wards that listings name without their district, mostly since the 2025
 * reform dropped the district level, mapped to the district renters still
 * search by. Only wards whose district is not in doubt.
 */
const WARD_DISTRICT: [RegExp, string][] = [
  [/\b(sai gon|ben nghe|ben thanh|da kao|tan dinh)\b/, 'District 1'],
  [/\b(thao dien|an khanh|an phu|thu thiem|binh trung( tay| dong)?|cat lai)\b/, 'District 2'],
  [/\b(vinh hoi|khanh hoi|xom chieu)\b/, 'District 4'],
  [/\b(phu my hung|tan hung|tan phong)\b/, 'District 7'],
];

function unaccent(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

/**
 * The district a listing is in, read off its free-text location, which the
 * sources write every way there is: "district 4", "Quận 4", "Binh Thanh
 * District", "District Binh Thanh", "Commune Nha Be", "Ward Sai Gon". A
 * numbered district wins, then a named one (not when it names a ward, as
 * "Tan Phu ward" in District 7 does), then a known ward. Null when none fits:
 * this groups rents by area and is not an address.
 */
export function areaOf(location: string | null): string | null {
  if (!location) return null;
  const s = unaccent(location);
  const numbered = s.match(/\b(?:district|dist\.?|quan|q\.?)\s*(\d{1,2})\b/);
  if (numbered && Number(numbered[1]) >= 1 && Number(numbered[1]) <= 12) return `District ${Number(numbered[1])}`;
  for (const name of NAMED_DISTRICTS) {
    const n = name.toLowerCase();
    if (new RegExp(`(?<!(ward|phuong|p\\.)\\s)\\b${n}\\b(?!\\s+(ward|phuong))`).test(s)) return name;
  }
  for (const [re, district] of WARD_DISTRICT) if (re.test(s)) return district;
  return null;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface AreaRent {
  area: string;
  count: number;
  medianVnd: number;
}

/** Median asking rent per area (to the nearest 100.000 ₫), areas with at least `min` priced listings. */
export function rentsByArea(listings: Listing[], min = 3): AreaRent[] {
  const by = new Map<string, number[]>();
  for (const l of listings) {
    const a = areaOf(l.location);
    if (!a || !l.price_vnd || l.price_vnd <= 0) continue;
    const list = by.get(a) ?? [];
    list.push(l.price_vnd);
    by.set(a, list);
  }
  return [...by.entries()]
    .filter(([, xs]) => xs.length >= min)
    .map(([area, xs]) => ({ area, count: xs.length, medianVnd: Math.round(median(xs) / 100_000) * 100_000 }))
    .sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));
}

// ---------------------------------------------------------------------------
// Shared copy. Facts here are the ones llms.txt states; keep them in step.

export const ONE_LINE =
  'Hausto helps renters in Ho Chi Minh City find a home and see it without chasing agents.';

const HOW_IT_WORKS = `
<h2>How it works</h2>
<ol>
  <li><strong>Search in plain English.</strong> Every listing is vibe checked - AI style analysis of the photos, what the place is like, who it suits and its honest downsides.</li>
  <li><strong>Request viewings for up to five places at once.</strong> Hausto contacts each agent in Vietnamese.</li>
  <li><strong>No bait listings.</strong> Before a viewing goes in your plan, the agent confirms the place is still available at the listed price. If it has gone or the price has changed, you hear that before going anywhere.</li>
  <li><strong>One plan on WhatsApp.</strong> Every confirmed viewing arrives in one message. Reply to confirm.</li>
  <li><strong>Your number stays private.</strong> Agents never get your phone number or name from Hausto.</li>
</ol>`;

const PRICING = `
<h2>Pricing</h2>
<ul>
  <li>Searching is free, and so is calling an agent yourself where the original ad lists their number.</li>
  <li>The first viewing Hausto arranges is free: one place, once per WhatsApp number.</li>
  <li>The Hausto Pass - USD 25 for 30 days, a one-off payment with nothing recurring - has Hausto arrange viewings after that, for as many places as you like.</li>
  <li>Money back if Hausto can't get you a single viewing while the Pass runs. <a href="/terms">Refund policy</a>.</li>
</ul>`;

export const FAQ: { q: string; a: string }[] = [
  {
    q: 'How do I rent an apartment in Ho Chi Minh City without chasing agents?',
    a: 'Shortlist up to five listings on Hausto and request viewings. Hausto contacts every agent in Vietnamese, checks each place is still available at the listed price, and sends you one viewing plan on WhatsApp.',
  },
  {
    q: 'Are the listings on Hausto real and still available?',
    a: 'Listings come from Vietnamese rental marketplaces and realtor uploads and are checked as still live on their source. Before a viewing is added to your plan, the agent confirms the place is available at the listed price.',
  },
  {
    q: 'Does the agent get my phone number?',
    a: 'No. Agents never get your phone number or name from Hausto. Everything goes through Hausto.',
  },
  {
    q: 'How much does Hausto cost?',
    a: 'Searching is free and your first arranged viewing is free. After that, the Hausto Pass is USD 25 for 30 days, a one-off payment, and covers every viewing Hausto arranges in that time.',
  },
  {
    q: 'Which cities does Hausto cover?',
    a: 'Search covers Ho Chi Minh City, Hanoi and Da Nang. Viewings are arranged in Ho Chi Minh City.',
  },
];

const ORGANIZATION = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'Hausto',
  url: SITE,
  logo: `${SITE}/logos/hausto-mark.png`,
  description: ONE_LINE,
  areaServed: { '@type': 'City', name: 'Ho Chi Minh City' },
};

function nav(): string {
  return `<nav><a href="/">Hausto</a> | <a href="/hub">Browse rentals</a> | <a href="/terms">Refund policy</a> | <a href="/privacy">Privacy</a></nav>`;
}

function listingLine(l: Listing): string {
  const bits = [areaOf(l.location), rent(l), l.rooms ? `${l.rooms} rooms` : null].filter(Boolean);
  return `<a href="/property/${esc(l.id)}">${esc(plain(l.title) || 'Rental listing')}</a>${bits.length ? ` - ${esc(bits.join(' - '))}` : ''}`;
}

function areaTable(rows: AreaRent[], total: number, asOf: string): string {
  if (rows.length === 0) return '';
  return `
<h2>Typical asking rents by area in Ho Chi Minh City</h2>
<p>Median monthly asking rent across ${total} live listings on Hausto, as of ${esc(asOf)}.</p>
<table>
  <thead><tr><th>Area</th><th>Listings</th><th>Median asking rent</th></tr></thead>
  <tbody>
${rows.map((r) => `    <tr><td>${esc(r.area)}</td><td>${r.count}</td><td>${esc(formatVnd(r.medianVnd))}</td></tr>`).join('\n')}
  </tbody>
</table>`;
}

// ---------------------------------------------------------------------------
// Pages

export function homePage(listings: Listing[], stats: SearchStats | null, asOf: string): Page {
  const rows = rentsByArea(listings);
  const inTable = rows.reduce((n, r) => n + r.count, 0);
  const statLine =
    stats?.total_active_listings
      ? `<p>${stats.total_active_listings.toLocaleString('en-US')} active listings${
          stats.verified_last_7_days ? `, ${stats.verified_last_7_days.toLocaleString('en-US')} checked as still live in the last 7 days` : ''
        }.</p>`
      : '';
  const latest = listings.slice(0, 60);

  const body = `
${nav()}
<main>
  <h1>Hausto - apartment rentals in Ho Chi Minh City, vibe checked, with viewings arranged for you</h1>
  <p>${esc(ONE_LINE)} Search listings in plain English, each one vibe checked. Request viewings for the places you like, and Hausto deals with the agents - in Vietnamese - checks each place is still free at the listed price, and comes back with one plan on WhatsApp.</p>
  ${statLine}
  ${HOW_IT_WORKS}
  ${areaTable(rows, inTable, asOf)}
  ${latest.length ? `<h2>Latest rentals in Ho Chi Minh City</h2>\n<ul>\n${latest.map((l) => `  <li>${listingLine(l)}</li>`).join('\n')}\n</ul>\n<p><a href="/hub">Browse every listing</a></p>` : '<p><a href="/hub">Browse rentals in Ho Chi Minh City</a></p>'}
  ${PRICING}
  <h2>Questions</h2>
  ${FAQ.map((f) => `<h3>${esc(f.q)}</h3>\n<p>${esc(f.a)}</p>`).join('\n  ')}
</main>`;

  return {
    route: '/',
    title: 'Hausto - Rent an apartment in Ho Chi Minh City, viewings arranged for you',
    description:
      'Vibe-checked apartment rentals in Ho Chi Minh City. Hausto contacts the agents in Vietnamese, confirms each place is still available, and sends one viewing plan on WhatsApp.',
    body,
    jsonLd: [
      ORGANIZATION,
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: FAQ.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
    changefreq: 'daily',
    priority: 1.0,
    lastmod: asOf,
  };
}

// ---------------------------------------------------------------------------
// Document

/** Hides the crawler copy as soon as scripts run, so people never see it. */
const HIDE_FOR_PEOPLE =
  '<script>document.documentElement.classList.add("hausto-js")</script>' +
  '<style>.hausto-js [data-prerender]{display:none}</style>';

function setMeta(html: string, attr: 'name' | 'property', key: string, value: string): string {
  const re = new RegExp(`<meta\\s+${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+content="[^"]*"\\s*/?>`, 'i');
  const tag = `<meta ${attr}="${key}" content="${esc(value)}" />`;
  return re.test(html) ? html.replace(re, tag) : html.replace('</head>', `    ${tag}\n  </head>`);
}

/**
 * index.html with the page's head and its content inside #root. Only the home
 * page is written now. index.html is also what the host serves for every
 * route with no file of its own (/hub, /property/<id>, /terms), so it names
 * no canonical or og:url - those would point every route at / - and leaves
 * both to the page that renders (Index.tsx, PropertyDetail.tsx).
 */
export function renderDocument(template: string, page: Page): string {
  let html = template;

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(page.title)}</title>`);
  html = setMeta(html, 'name', 'description', page.description);
  html = setMeta(html, 'property', 'og:title', page.title);
  html = setMeta(html, 'property', 'og:description', page.description);

  html = html.replace(/\s*<link rel="canonical"[^>]*>/i, '');
  const extraHead = [
    // JSON-LD: `<` escaped so no string inside it can close the script tag.
    ...(page.jsonLd ?? []).map(
      (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`,
    ),
    HIDE_FOR_PEOPLE,
  ];
  html = html.replace('</head>', `    ${extraHead.join('\n    ')}\n  </head>`);

  const root = /<div id="root">\s*<\/div>/;
  if (!root.test(html)) throw new Error('seo-prerender: template has no empty <div id="root"></div>');
  return html.replace(root, `<div id="root"><div data-prerender>${page.body}</div></div>`);
}

export interface SitemapEntry {
  route: string;
  changefreq: string;
  priority: number;
  lastmod?: string;
}

export function renderSitemap(pages: SitemapEntry[]): string {
  const urls = pages
    .map((p) => {
      const loc = p.route === '/' ? `${SITE}/` : `${SITE}${p.route}`;
      return `  <url>\n    <loc>${esc(loc)}</loc>${p.lastmod ? `\n    <lastmod>${p.lastmod}</lastmod>` : ''}\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority.toFixed(1)}</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/**
 * Every URL the sitemap lists: the home page, the hub, the policies and one
 * entry per live listing, dated by when it was last checked live on its
 * source. Lovable renders each for verified crawlers.
 */
export function sitemapEntries(home: Page, listings: Listing[], asOf: string): SitemapEntry[] {
  return [
    home,
    { route: '/hub', changefreq: 'daily', priority: 0.9, lastmod: asOf },
    { route: '/terms', changefreq: 'monthly', priority: 0.4 },
    { route: '/privacy', changefreq: 'monthly', priority: 0.3 },
    ...listings.map((l) => ({
      route: `/property/${l.id}`,
      changefreq: 'daily',
      priority: 0.7,
      lastmod: day(l.last_verified_at) ?? day(l.crawled_at) ?? asOf,
    })),
  ];
}

// ---------------------------------------------------------------------------
// Data

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;

export async function fetchListings(
  max: number,
  log: (m: string) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<{ listings: Listing[]; stats: SearchStats | null }> {
  const started = Date.now();
  const seen = new Set<string>();
  const listings: Listing[] = [];
  let stats: SearchStats | null = null;

  for (let offset = 0; offset < max; offset += PAGE_SIZE) {
    if (Date.now() - started > FETCH_BUDGET_MS) {
      log(`stopped fetching after ${FETCH_BUDGET_MS / 1000}s with ${listings.length} listings`);
      break;
    }
    const url = `${SEARCH_URL}?city=hcmc&limit=${PAGE_SIZE}&offset=${offset}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`public-property-search answered ${res.status} at offset ${offset}`);
    const body = (await res.json()) as { results?: Listing[]; total?: number; stats?: SearchStats };
    stats ??= body.stats ?? null;
    const page = body.results ?? [];
    for (const l of page) {
      if (!l?.id || !UUIDISH.test(String(l.id)) || seen.has(l.id)) continue;
      seen.add(l.id);
      listings.push(l);
    }
    if (page.length < PAGE_SIZE || (body.total !== undefined && offset + PAGE_SIZE >= body.total)) break;
  }
  return { listings: listings.slice(0, max), stats };
}

async function loadListings(log: (m: string) => void) {
  const fixture = process.env.SEO_PRERENDER_FIXTURE;
  const max = Number(process.env.SEO_PRERENDER_MAX) || 1500;
  if (fixture) {
    const body = JSON.parse(await fs.readFile(fixture, 'utf8'));
    return { listings: (body.results ?? body) as Listing[], stats: (body.stats ?? null) as SearchStats | null };
  }
  return fetchListings(max, log);
}

// ---------------------------------------------------------------------------
// Plugin

export function seoPrerender(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'hausto-seo-prerender',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      if (process.env.SEO_PRERENDER === 'off') return;
      const log = (m: string) => console.log(`[seo-prerender] ${m}`);
      try {
        const templatePath = path.join(outDir, 'index.html');
        const template = await fs.readFile(templatePath, 'utf8');
        const asOf = new Date().toISOString().slice(0, 10);

        let listings: Listing[] = [];
        let stats: SearchStats | null = null;
        try {
          ({ listings, stats } = await loadListings(log));
        } catch (e) {
          log(`listings unavailable, writing the home page and a sitemap without listings: ${(e as Error).message}`);
        }

        const home = homePage(listings, stats, asOf);
        await fs.writeFile(templatePath, renderDocument(template, home));
        const entries = sitemapEntries(home, listings, asOf);
        await fs.writeFile(path.join(outDir, 'sitemap.xml'), renderSitemap(entries));
        log(`wrote the home page and sitemap.xml (${entries.length} URLs, ${listings.length} listings) under ${path.relative(root, outDir) || '.'}`);
      } catch (e) {
        // Never fail the build over this: the SPA works without it.
        console.warn(`[seo-prerender] skipped: ${(e as Error).message}`);
      }
    },
  };
}
