// Hashes the relevant text of every official page in rules/sources.lock.json so a rules-change
// issue can be opened when Apple or Google edit a page our rules depend on (brief §8). A page
// that now redirects to a different page (moved) or answers 404/410 (gone) is reported as such,
// with the rules citing it, so a retired source is re-sourced instead of looking like an edit.
//
// This is maintainer/CI tooling run by Node — it is never bundled into apps/web or packages/core,
// so it doesn't touch hard constraint 1.
//
//   npx tsx scripts/rules-watch.ts --check [--drift-out drift.json]   exit 1 on any drift
//   npx tsx scripts/rules-watch.ts --update                           accept current hashes
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const rulesDir = join(repoRoot, 'rules');
const lockPath = join(rulesDir, 'sources.lock.json');

export interface SourceEntry {
  url: string;
  /**
   * What to fetch instead of `url`: Apple's DocC JSON for a JS-rendered page, or a devsite page
   * pinned to English with `?hl=en` (devsite otherwise localises by visitor).
   */
  fetchUrl?: string;
  sha256: string | null;
  checkedAt: string | null;
}

export interface SourcesLock {
  note: string;
  sources: SourceEntry[];
}

/** What fetching a watched source found. */
export type SourceResult =
  | { kind: 'ok'; hash: string }
  /** Redirected to a different page; `hash` is of the page it landed on. */
  | { kind: 'moved'; finalUrl: string; hash: string }
  /** HTTP 404 or 410. */
  | { kind: 'gone'; status: number };

export interface Drift {
  url: string;
  /** `changed`: same page, new text. `moved`/`gone`: the source itself needs replacing. */
  kind: 'changed' | 'moved' | 'gone';
  previous: string | null;
  current?: string;
  finalUrl?: string;
  status?: number;
  /** Rule IDs (and seed files) that cite this source. */
  citedBy: string[];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The slice of `html` from the first `startMarker` to the matching close of its element. */
function sliceElement(html: string, startMarker: RegExp, tag: string): string | undefined {
  const start = html.search(startMarker);
  if (start < 0) return undefined;
  const open = new RegExp(`<${tag}\\b`, 'gi');
  const close = new RegExp(`</${tag}\\s*>`, 'gi');
  let depth = 0;
  let cursor = start;
  for (;;) {
    open.lastIndex = cursor;
    close.lastIndex = cursor;
    const nextOpen = open.exec(html);
    const nextClose = close.exec(html);
    if (!nextClose) return html.slice(start);
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      cursor = nextOpen.index + 1;
    } else {
      depth -= 1;
      cursor = nextClose.index + nextClose[0].length;
      if (depth === 0) return html.slice(start, cursor);
    }
  }
}

/**
 * The page's article text: devsite's article body on developer.android.com, the article content
 * on support.google.com, `<main>` elsewhere, else `<body>` — with scripts, styles and page chrome
 * removed, so a redesign of navigation or a rotated analytics snippet doesn't count as a rules
 * change.
 */
export function extractHtmlText(html: string): string {
  const region =
    sliceElement(html, /<div[^>]*class="[^"]*devsite-article-body/i, 'div') ??
    sliceElement(html, /<div[^>]*class="article-content-container"/i, 'div') ??
    sliceElement(html, /<main\b/i, 'main') ??
    sliceElement(html, /<body\b/i, 'body') ??
    html;
  const withoutNoise = region
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|nav|header|footer)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  return normalizeText(decodeEntities(withoutNoise.replace(/<[^>]+>/g, ' ')));
}

function collectDocCText(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectDocCText(child, out);
    return;
  }
  if (node === null || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    // `identifier` keeps inline links: Apple lists most required-reason APIs as references.
    if ((key === 'text' || key === 'code' || key === 'identifier') && typeof value === 'string') {
      out.push(value);
    } else if (key === 'code' && Array.isArray(value)) {
      out.push(...value.filter((line): line is string => typeof line === 'string'));
    } else collectDocCText(value, out);
  }
}

/**
 * The prose of an Apple DocC JSON document: its abstract and content sections. `references` and
 * `metadata` are skipped — they hold sidebar links and build identifiers that change with
 * unrelated pages.
 */
export function extractDocCText(json: string): string {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return normalizeText(json);
  }
  if (doc === null || typeof doc !== 'object') return '';
  const record = doc as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ['abstract', 'primaryContentSections', 'sections']) {
    collectDocCText(record[key], out);
  }
  return normalizeText(out.join(' '));
}

export function extractText(body: string, contentType: string): string {
  return contentType.includes('json') ? extractDocCText(body) : extractHtmlText(body);
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Whether two URLs are the same page: same origin and path, ignoring the query, fragment and a
 * trailing slash (help pages add `hl=` and tracking parameters when they redirect). */
export function isSamePage(a: string, b: string): boolean {
  const normalize = (raw: string): string => {
    const url = new URL(raw);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
  };
  return normalize(a) === normalize(b);
}

/** Classifies a finished fetch, or returns undefined for a failure that is not a verdict on the
 * source (5xx, 429, other errors), which the caller reports as a failed run. */
export function classifyResponse(
  requestedUrl: string,
  finalUrl: string,
  status: number,
): 'ok' | 'moved' | 'gone' | undefined {
  if (status === 404 || status === 410) return 'gone';
  if (status < 200 || status >= 300) return undefined;
  return isSamePage(requestedUrl, finalUrl) ? 'ok' : 'moved';
}

export function findDrift(
  sources: readonly SourceEntry[],
  results: ReadonlyMap<string, SourceResult>,
  citations: ReadonlyMap<string, readonly string[]> = new Map(),
): Drift[] {
  const drift: Drift[] = [];
  for (const source of sources) {
    const result = results.get(source.url);
    if (result === undefined) continue;
    const citedBy = [...(citations.get(source.url) ?? [])];
    const previous = source.sha256;
    if (result.kind === 'gone') {
      drift.push({ url: source.url, kind: 'gone', previous, status: result.status, citedBy });
    } else if (result.kind === 'moved') {
      drift.push({
        url: source.url,
        kind: 'moved',
        previous,
        current: result.hash,
        finalUrl: result.finalUrl,
        citedBy,
      });
    } else if (result.hash !== previous) {
      drift.push({ url: source.url, kind: 'changed', previous, current: result.hash, citedBy });
    }
  }
  return drift;
}

/**
 * Which rules cite each source URL: rule IDs from rules.json's `sources`, and the seed file name
 * for a seed's top-level `source`.
 */
export function collectCitations(files: ReadonlyMap<string, unknown>): Map<string, string[]> {
  const citations = new Map<string, string[]>();
  const cite = (url: unknown, by: string): void => {
    if (typeof url !== 'string') return;
    const list = citations.get(url) ?? [];
    if (!list.includes(by)) list.push(by);
    citations.set(url, list);
  };
  for (const [name, data] of files) {
    if (data === null || typeof data !== 'object') continue;
    const record = data as Record<string, unknown>;
    if (Array.isArray(record.rules)) {
      for (const rule of record.rules as unknown[]) {
        const { id, sources } = (rule ?? {}) as { id?: unknown; sources?: unknown };
        if (typeof id !== 'string' || !Array.isArray(sources)) continue;
        for (const source of sources as unknown[]) cite((source as { url?: unknown }).url, id);
      }
    }
    cite(record.source, `rules/${name}`);
  }
  return citations;
}

async function checkSource(source: SourceEntry): Promise<SourceResult> {
  const requested = source.fetchUrl ?? source.url;
  const response = await fetch(requested, {
    headers: {
      'accept-language': 'en-US,en;q=0.9',
      'user-agent': 'store-ready-rules-watch (+https://github.com/umerasiflhe/store-ready-checker)',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  const verdict = classifyResponse(requested, response.url || requested, response.status);
  if (verdict === 'gone') return { kind: 'gone', status: response.status };
  if (verdict === undefined) {
    throw new Error(`${source.url}: HTTP ${String(response.status)}`);
  }
  const text = extractText(await response.text(), response.headers.get('content-type') ?? '');
  if (text.length < 200) {
    // Far too little text means the extraction broke (a redesign or a JS-only page), not that
    // the rules changed — fail loudly instead of hashing an empty string.
    throw new Error(`${source.url}: only ${String(text.length)} characters of text extracted`);
  }
  const hash = sha256(text);
  return verdict === 'moved'
    ? { kind: 'moved', finalUrl: response.url, hash }
    : { kind: 'ok', hash };
}

function loadCitations(): Map<string, string[]> {
  const files = new Map<string, unknown>();
  for (const name of readdirSync(rulesDir)) {
    if (!name.endsWith('.json') || name === 'sources.lock.json') continue;
    files.set(name, JSON.parse(readFileSync(join(rulesDir, name), 'utf8')) as unknown);
  }
  return collectCitations(files);
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const update = process.argv.includes('--update');
  const driftOut = argValue('--drift-out');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as SourcesLock;

  const results = new Map<string, SourceResult>();
  for (const source of lock.sources) {
    results.set(source.url, await checkSource(source));
  }
  const drift = findDrift(lock.sources, results, loadCitations());

  if (update) {
    const today = new Date().toISOString().slice(0, 10);
    for (const entry of drift) {
      const source = lock.sources.find((s) => s.url === entry.url);
      if (source === undefined) continue;
      if (entry.kind !== 'changed' || entry.current === undefined) {
        // A moved or removed page is never accepted as a hash change: the rules citing it need
        // a new source first, then the lock entry is replaced by hand.
        console.error(`NOT ACCEPTED ${entry.url} is ${describe(entry)}; re-source it first.`);
        process.exitCode = 1;
        continue;
      }
      source.sha256 = entry.current;
      source.checkedAt = today;
    }
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    console.log(`Updated ${lockPath}.`);
    return;
  }

  if (driftOut !== undefined) writeFileSync(driftOut, `${JSON.stringify(drift, null, 2)}\n`);
  if (drift.length === 0) {
    console.log(`No drift: all ${String(lock.sources.length)} watched sources match.`);
    return;
  }
  for (const entry of drift) {
    console.error(`DRIFT ${entry.url} ${describe(entry)} (cited by ${citedByText(entry)})`);
  }
  process.exit(1);
}

function describe(entry: Drift): string {
  if (entry.kind === 'gone') return `gone (HTTP ${String(entry.status)})`;
  if (entry.kind === 'moved') return `moved to ${entry.finalUrl ?? '?'}`;
  return `changed: ${entry.previous ?? '(never hashed)'} -> ${entry.current ?? '?'}`;
}

function citedByText(entry: Drift): string {
  return entry.citedBy.length > 0 ? entry.citedBy.join(', ') : 'nothing';
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
