import { describe, expect, it } from 'vitest';
import {
  classifyResponse,
  collectCitations,
  extractDocCText,
  extractHtmlText,
  extractText,
  findDrift,
  isSamePage,
  normalizeText,
  sha256,
  type SourceResult,
} from './rules-watch.ts';

describe('extractHtmlText', () => {
  it('uses the devsite article body and ignores the surrounding page chrome', () => {
    const html = `<html><body><nav>Docs Home</nav>
      <div class="devsite-article-body clearfix"><h1>Target API level</h1>
        <div class="note"><p>Apps must target   API 35.</p></div></div>
      <footer>Last updated 2026-10-01 UTC.</footer></body></html>`;
    expect(extractHtmlText(html)).toBe('Target API level Apps must target API 35.');
  });

  it('uses the Google Help article content, ignoring the rest of the body', () => {
    const html = `<body><script nonce="abc123">gtag();</script><header>Play Console Help</header>
      <div class="article-content-container"><div class="cc"><p>TV: Required as of 1 Aug, 2026.</p>
      </div></div><div class="article-survey-container">Was this helpful?</div></body>`;
    expect(extractHtmlText(html)).toBe('TV: Required as of 1 Aug, 2026.');
  });

  it('falls back to <main>, dropping scripts, styles, comments and nav', () => {
    const html = `<body><header>Apple Developer</header><main id="m">
      <script>window.analytics = 1;</script><style>p{}</style><!-- build 123 -->
      <nav>Breadcrumb</nav><p>Xcode&nbsp;26 &amp; the iOS&#x20;26 SDK &#8212; required.</p>
      </main></body>`;
    expect(extractHtmlText(html)).toBe('Xcode 26 & the iOS 26 SDK — required.');
  });

  it('falls back to <body> when there is no article or main element', () => {
    expect(extractHtmlText('<html><body><p>Hello</p></body></html>')).toBe('Hello');
  });

  it('is stable across whitespace-only changes', () => {
    const a = extractHtmlText('<main><p>One\n  two</p></main>');
    const b = extractHtmlText('<main>\n<p>One two</p>\n</main>');
    expect(sha256(a)).toBe(sha256(b));
  });
});

describe('extractDocCText', () => {
  const doc = {
    metadata: { title: 'Describing use of required reason API', build: 'abc123' },
    abstract: [{ type: 'text', text: 'Ensure your use of covered API is consistent.' }],
    primaryContentSections: [
      {
        kind: 'content',
        content: [
          { type: 'paragraph', inlineContent: [{ type: 'text', text: 'Use reason 35F9.1.' }] },
          {
            type: 'paragraph',
            inlineContent: [
              { type: 'reference', identifier: 'doc://com.apple.documentation/documentation/x' },
            ],
          },
          { type: 'codeListing', code: ['<key>NSPrivacyAccessedAPIType</key>'] },
        ],
      },
    ],
    references: { sidebar: { title: 'Unrelated page that changes often' } },
  };

  it('keeps the abstract, content and inline links, and skips metadata and references', () => {
    expect(extractDocCText(JSON.stringify(doc))).toBe(
      'Ensure your use of covered API is consistent. Use reason 35F9.1. doc://com.apple.documentation/documentation/x <key>NSPrivacyAccessedAPIType</key>',
    );
  });

  it('never throws on malformed JSON', () => {
    expect(extractDocCText('{not json')).toBe('{not json');
    expect(extractDocCText('null')).toBe('');
  });

  it('is picked by extractText for JSON content types', () => {
    expect(extractText(JSON.stringify(doc), 'application/json')).toContain('35F9.1');
    expect(extractText('<main>x</main>', 'text/html; charset=utf-8')).toBe('x');
  });
});

describe('findDrift', () => {
  const sources = [
    { url: 'https://a', sha256: 'same', checkedAt: '2026-10-22' },
    { url: 'https://b', sha256: 'old', checkedAt: '2026-10-22' },
    { url: 'https://c', sha256: null, checkedAt: null },
  ];

  it('reports sources whose hash changed or was never recorded, with the rules citing them', () => {
    const results = new Map<string, SourceResult>([
      ['https://a', { kind: 'ok', hash: 'same' }],
      ['https://b', { kind: 'ok', hash: 'new' }],
      ['https://c', { kind: 'ok', hash: 'first' }],
    ]);
    const citations = new Map([['https://b', ['AND-16K-001']]]);
    expect(findDrift(sources, results, citations)).toEqual([
      {
        url: 'https://b',
        kind: 'changed',
        previous: 'old',
        current: 'new',
        citedBy: ['AND-16K-001'],
      },
      { url: 'https://c', kind: 'changed', previous: null, current: 'first', citedBy: [] },
    ]);
  });

  it('reports a moved or removed source even when the text hash is unchanged', () => {
    const results = new Map<string, SourceResult>([
      ['https://a', { kind: 'moved', finalUrl: 'https://a2', hash: 'same' }],
      ['https://b', { kind: 'gone', status: 404 }],
    ]);
    expect(findDrift(sources, results)).toEqual([
      {
        url: 'https://a',
        kind: 'moved',
        previous: 'same',
        current: 'same',
        finalUrl: 'https://a2',
        citedBy: [],
      },
      { url: 'https://b', kind: 'gone', previous: 'old', status: 404, citedBy: [] },
    ]);
  });
});

describe('classifyResponse', () => {
  const page = 'https://support.google.com/googleplay/android-developer/answer/17492799?hl=en';

  it('is ok for a 2xx on the same page, whatever the query string', () => {
    expect(classifyResponse(page, `${page}&sjid=123`, 200)).toBe('ok');
    expect(
      classifyResponse(
        'https://developer.android.com/guide/practices/page-sizes',
        'https://developer.android.com/guide/practices/page-sizes/',
        200,
      ),
    ).toBe('ok');
  });

  it('is moved when redirects land on a different page', () => {
    expect(
      classifyResponse(
        page,
        'https://support.google.com/googleplay/android-developer/answer/18852573?hl=en',
        200,
      ),
    ).toBe('moved');
  });

  it('is gone for 404 and 410', () => {
    expect(classifyResponse(page, page, 404)).toBe('gone');
    expect(classifyResponse(page, page, 410)).toBe('gone');
  });

  it('gives no verdict for a transient failure', () => {
    expect(classifyResponse(page, page, 429)).toBeUndefined();
    expect(classifyResponse(page, page, 503)).toBeUndefined();
  });
});

describe('isSamePage', () => {
  it('ignores the query, fragment, trailing slash and case', () => {
    expect(isSamePage('https://x.dev/A/b/?hl=en#top', 'https://x.dev/a/b')).toBe(true);
    expect(isSamePage('https://x.dev/a/b', 'https://x.dev/a/c')).toBe(false);
    expect(isSamePage('https://x.dev/a', 'https://y.dev/a')).toBe(false);
  });
});

describe('collectCitations', () => {
  it('maps each URL to the rule IDs and seed files that cite it', () => {
    const files = new Map<string, unknown>([
      [
        'rules.json',
        {
          rules: [
            { id: 'AND-16K-001', sources: [{ url: 'https://play' }, { url: 'https://guide' }] },
            { id: 'AND-16K-002', sources: [{ url: 'https://play' }] },
          ],
        },
      ],
      ['apple-listed-sdks.json', { source: 'https://apple-sdks' }],
    ]);
    const citations = collectCitations(files);
    expect(citations.get('https://play')).toEqual(['AND-16K-001', 'AND-16K-002']);
    expect(citations.get('https://guide')).toEqual(['AND-16K-001']);
    expect(citations.get('https://apple-sdks')).toEqual(['rules/apple-listed-sdks.json']);
  });
});

describe('normalizeText', () => {
  it('collapses all whitespace runs', () => {
    expect(normalizeText('  a\n\t b  ')).toBe('a b');
  });
});
