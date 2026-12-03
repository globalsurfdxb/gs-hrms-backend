import sanitize from 'sanitize-html';

/* Sanitiser for HTML that people upload or type: offer-letter templates (hiring step 6a), a letter hand-edited for one
   candidate and, later, email templates (step 8). Allowlist only (CLAUDE.md rule 13, docs/security.md):
   - document tags only: no script, style, iframe, form, svg, base, link, meta;
   - no event handlers and no `style` beyond `text-align` and a percentage `width`;
   - only the letter layout's own classes;
   - images only as inline PNG / JPEG `data:` URIs (Word uploads embed them this way): nothing is fetched from the
     network when the letter is shown or turned into a PDF;
   - links only http(s) and mailto.
   Merge fields (`{{field}}`) are plain text, so they pass through. */

/** Classes the letter layout understands (frontend lib/hiringLetters.ts CSS). */
export const LETTER_CLASSES = ['c', 'pb', 'keep', 'n', 't', 'b', 'sec', 'e', 'd', 'ctc'] as const;

/** Upper bound for a whole template or letter, images included. */
export const MAX_HTML_LENGTH = 2_000_000;

const INLINE_IMAGE = /^data:image\/(png|jpeg);base64,[a-z0-9+/=\s]+$/i;

const OPTIONS: sanitize.IOptions = {
  allowedTags: [
    'p',
    'br',
    'h1',
    'h2',
    'h3',
    'h4',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'sub',
    'sup',
    'span',
    'div',
    'blockquote',
    'ul',
    'ol',
    'li',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'img',
    'a',
    'hr',
  ],
  allowedAttributes: {
    '*': ['class', 'style'],
    td: ['class', 'style', 'colspan', 'rowspan'],
    th: ['class', 'style', 'colspan', 'rowspan'],
    img: ['src', 'alt', 'width', 'height'],
    a: ['href'],
  },
  allowedClasses: { '*': [...LETTER_CLASSES] },
  allowedStyles: {
    '*': { 'text-align': [/^(left|right|center|justify)$/] },
    td: { 'text-align': [/^(left|right|center|justify)$/], width: [/^\d{1,3}(\.\d+)?%$/] },
    th: { 'text-align': [/^(left|right|center|justify)$/], width: [/^\d{1,3}(\.\d+)?%$/] },
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['data'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  // Anything that could fetch, run or hide content goes, together with its text.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'head', 'iframe', 'object', 'svg'],
  exclusiveFilter: (frame) => frame.tag === 'img' && !INLINE_IMAGE.test(frame.attribs.src ?? ''),
};

/** Cleans untrusted HTML to the allowlist above. */
export function sanitizeHtml(html: string): string {
  return sanitize(html, OPTIONS).trim();
}

/** True when the HTML has no visible text and no image (e.g. a Word file with nothing in it). */
export function isBlankHtml(html: string): boolean {
  if (/<img\b/i.test(html)) return false;
  return sanitize(html, { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;|\s/g, '') === '';
}
