/**
 * Build-time prerendering for crawlers that do not run JavaScript.
 *
 * The renter SPA ships an empty `<div id="root">`. Googlebot renders it; the
 * AI search crawlers do not - OAI-SearchBot (ChatGPT search), Claude-SearchBot
 * and Claude-User, PerplexityBot all read the HTML the server sends and stop.
 * To them every page on hausto.com was the same blank shell, so Hausto could
 * not be cited for "rent an apartment in Ho Chi Minh City" however good the
 * listings were.
 *
 * After `vite build`, this writes a real HTML document for the pages worth
 * citing: the home page, the hub, and one page per live HCMC listing, each
 * with its own title, description, canonical, Open Graph tags, JSON-LD and
 * readable content inside #root. It also writes sitemap.xml to match.
 *
 * Nothing changes for people. The static content is hidden the moment the
 * page's first script runs (the `hausto-js` class below), and React's
 * createRoot replaces it on mount - there is no hydration to mismatch.
 *
 * Listings come from `public-property-search`, the same public contract the
 * llms.txt and the WhatsApp agent use, so nothing here can carry what that
 * function withholds (invariant 4: no agent numbers, `source_url` null).
 *
 * It must never break a build. The renter SPA publishes from Lovable, whose
 * build may have no network: if the API cannot be reached, the home page and
 * hub are still written from static copy, the listing pages are skipped, and
 * the build goes on. Listing pages are as fresh as the last publish.
 *
 * Env:
 *   SEO_PRERENDER=off            skip entirely
 *   SEO_PRERENDER_FIXTURE=path   read listings from a JSON file (tests, offline)
 *   SEO_PRERENDER_MAX=n          cap on listing pages (default 1500)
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
  image?: string;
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

function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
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

/** Rows on the hub page. Every listing is in the sitemap; this is a sample. */
const HUB_ROWS = 300;

export function hubPage(listings: Listing[], asOf: string): Page {
  const rows = listings
    .slice(0, HUB_ROWS)
    .map(
      (l) =>
        `    <tr><td><a href="/property/${esc(l.id)}">${esc(plain(l.title) || 'Rental listing')}</a></td><td>${esc(areaOf(l.location) ?? '')}</td><td>${esc(l.price_vnd ? formatVnd(l.price_vnd) : '')}</td><td>${esc(l.rooms ?? '')}</td><td>${esc(l.size ? `${l.size} m²` : '')}</td><td>${esc((l.style_tags ?? []).slice(0, 3).join(', '))}</td></tr>`,
    )
    .join('\n');

  const body = `
${nav()}
<main>
  <h1>Rentals in Ho Chi Minh City</h1>
  <p>Verified rental listings in Ho Chi Minh City, each vibe checked, duplicates merged. Request viewings for up to five and Hausto arranges them with the agents for you.</p>
  ${
    listings.length
      ? `<p>${listings.length} listings as of ${esc(asOf)}${listings.length > HUB_ROWS ? `, the latest ${HUB_ROWS} below` : ''}.</p>
<table>
  <thead><tr><th>Listing</th><th>Area</th><th>Rent a month</th><th>Rooms</th><th>Size</th><th>Vibe</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>`
      : ''
  }
  ${HOW_IT_WORKS}
</main>`;

  return {
    route: '/hub',
    title: 'Rentals in Ho Chi Minh City - Hausto',
    description:
      'Browse verified, vibe-checked rental apartments in Ho Chi Minh City with prices, sizes and areas. Request viewings and Hausto arranges them with the agents.',
    body,
    jsonLd: listings.length
      ? [
          {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: 'Rentals in Ho Chi Minh City',
            numberOfItems: listings.length,
            itemListElement: listings.slice(0, 100).map((l, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              url: `${SITE}/property/${l.id}`,
              name: plain(l.title),
            })),
          },
        ]
      : undefined,
    changefreq: 'daily',
    priority: 0.9,
    lastmod: asOf,
  };
}

export function listingPage(l: Listing, asOf: string): Page {
  const title = plain(l.title) || 'Rental listing';
  const area = areaOf(l.location);
  const price = rent(l);
  const checked = day(l.last_verified_at) ?? day(l.crawled_at);
  const styles = (l.style_tags ?? []).filter(Boolean);
  const highlights = (l.highlights ?? []).map(plain).filter(Boolean).slice(0, 12);
  const amenities = (l.amenities ?? []).map(plain).filter(Boolean).slice(0, 20);
  const desc = plain(l.description);
  const facts: [string, string | null][] = [
    ['Location', plain(l.location) || null],
    ['Rent', price],
    ['Rooms', l.rooms ? String(l.rooms) : null],
    ['Size', l.size ? `${l.size} m²` : null],
    ['Vibe', styles.length ? styles.join(', ') : null],
    ['Last checked live on its source', checked],
  ];

  const summary = [title, area ? `in ${area}, Ho Chi Minh City` : null, price ? `- ${price}` : null]
    .filter(Boolean)
    .join(' ');

  const body = `
${nav()}
<main>
  <article>
    <h1>${esc(title)}</h1>
    ${l.images?.[0] ? `<img src="${esc(l.images[0])}" alt="${esc(title)}" width="800" loading="lazy">` : ''}
    <dl>
${facts
  .filter(([, v]) => v)
  .map(([k, v]) => `      <dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
  .join('\n')}
    </dl>
    ${desc ? `<h2>About this place</h2>\n    <p>${esc(desc)}</p>` : ''}
    ${highlights.length ? `<h2>Highlights</h2>\n    <ul>${highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    ${amenities.length ? `<h2>Amenities</h2>\n    <ul>${amenities.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
    <h2>See it without chasing the agent</h2>
    <p>Request a viewing on Hausto. Hausto contacts the agent in Vietnamese, confirms the place is still available at this price, and sends your viewing plan on WhatsApp. The agent never gets your phone number.</p>
    <p><a href="/hub">More rentals in Ho Chi Minh City</a></p>
  </article>
</main>`;

  return {
    route: `/property/${l.id}`,
    title: `${clip(title, 70)} - Hausto`,
    description: clip(desc ? `${summary}. ${desc}` : `${summary}. Vibe checked on Hausto, with viewings arranged for you.`, 158),
    body,
    image: l.images?.[0],
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'RealEstateListing',
        name: title,
        description: desc || undefined,
        url: `${SITE}/property/${l.id}`,
        image: l.images?.slice(0, 5),
        datePosted: day(l.listed_at) ?? undefined,
        dateModified: checked ?? undefined,
        address: {
          '@type': 'PostalAddress',
          addressLocality: plain(l.location) || 'Ho Chi Minh City',
          addressRegion: 'Ho Chi Minh City',
          addressCountry: 'VN',
        },
        ...(l.price_vnd && l.price_vnd > 0
          ? {
              offers: {
                '@type': 'Offer',
                price: l.price_vnd,
                priceCurrency: 'VND',
                businessFunction: 'http://purl.org/goodrelations/v1#LeaseOut',
                availability: 'https://schema.org/InStock',
              },
            }
          : {}),
        ...(l.size ? { floorSize: { '@type': 'QuantitativeValue', value: Number(l.size) || l.size, unitCode: 'MTK' } } : {}),
      },
    ],
    changefreq: 'daily',
    priority: 0.7,
    lastmod: checked ?? asOf,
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

export function renderDocument(template: string, page: Page): string {
  const url = page.route === '/' ? `${SITE}/` : `${SITE}${page.route}`;
  let html = template;

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(page.title)}</title>`);
  html = setMeta(html, 'name', 'description', page.description);
  html = setMeta(html, 'property', 'og:title', page.title);
  html = setMeta(html, 'property', 'og:description', page.description);
  // index.html is also what the host serves for every route with no file of
  // its own (/complexes/<slug>, /terms, a listing newer than the publish). A
  // canonical or og:url there would name / as the page for all of them, so
  // the home page leaves both to Index.tsx, which sets them when it renders.
  const isHome = page.route === '/';
  if (!isHome) html = setMeta(html, 'property', 'og:url', url);
  if (page.image) {
    html = setMeta(html, 'property', 'og:image', page.image);
    html = setMeta(html, 'name', 'twitter:image', page.image);
  }

  html = html.replace(/\s*<link rel="canonical"[^>]*>/i, '');
  const extraHead = [
    ...(isHome ? [] : [`<link rel="canonical" href="${esc(url)}" />`]),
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

export function renderSitemap(pages: { route: string; changefreq: string; priority: number; lastmod?: string }[]): string {
  const urls = pages
    .map((p) => {
      const loc = p.route === '/' ? `${SITE}/` : `${SITE}${p.route}`;
      return `  <url>\n    <loc>${esc(loc)}</loc>${p.lastmod ? `\n    <lastmod>${p.lastmod}</lastmod>` : ''}\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority.toFixed(1)}</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Routes with no prerendered body that still belong in the sitemap. */
const OTHER_SITEMAP_ROUTES = [
  { route: '/terms', changefreq: 'monthly', priority: 0.4 },
  { route: '/privacy', changefreq: 'monthly', priority: 0.3 },
] as const;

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
          log(`listings unavailable, writing static pages only: ${(e as Error).message}`);
        }

        const pages: Page[] = [homePage(listings, stats, asOf), hubPage(listings, asOf), ...listings.map((l) => listingPage(l, asOf))];

        for (const page of pages) {
          // `/hub` -> hub.html, not hub/index.html: static hosts serve the
          // extensionless URL from the .html file, where a directory index is
          // often reached only with a trailing slash (or after a redirect).
          const file = page.route === '/' ? templatePath : path.join(outDir, `${page.route.replace(/^\//, '')}.html`);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, renderDocument(template, page));
        }
        await fs.writeFile(path.join(outDir, 'sitemap.xml'), renderSitemap([...pages, ...OTHER_SITEMAP_ROUTES]));
        log(`wrote ${pages.length} pages (${listings.length} listings) and sitemap.xml under ${path.relative(root, outDir) || '.'}`);
      } catch (e) {
        // Never fail the build over this: the SPA works without it.
        console.warn(`[seo-prerender] skipped: ${(e as Error).message}`);
      }
    },
  };
}
