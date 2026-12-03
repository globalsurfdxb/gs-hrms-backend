import { isBlankHtml, sanitizeHtml } from './html-sanitizer.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('sanitizeHtml', () => {
  it('keeps letter markup, layout classes, text-align and merge fields', () => {
    const html =
      '<h1 class="c">LETTER</h1><p style="text-align:right">{{letter.date}}</p>' +
      '<table class="ctc keep"><tr><td style="width:40%" colspan="2" class="n">1</td></tr></table>';
    expect(sanitizeHtml(html)).toBe(html.replace('<tr>', '<tr>'));
  });

  it.each([
    ['<script>alert(1)</script><p>a</p>', '<p>a</p>'],
    ['<style>p{}</style><p>a</p>', '<p>a</p>'],
    ['<p onclick="x()">a</p>', '<p>a</p>'],
    ['<iframe src="https://x"></iframe><p>a</p>', '<p>a</p>'],
    ['<svg><circle/></svg><p>a</p>', '<p>a</p>'],
    ['<base href="https://evil/"><p>a</p>', '<p>a</p>'],
    ['<form><input></form><p>a</p>', '<p>a</p>'],
  ])('removes dangerous markup %s', (input, out) => {
    expect(sanitizeHtml(input)).toBe(out);
  });

  it('drops unknown classes and styles other than text-align / width', () => {
    expect(sanitizeHtml('<p class="c evil" style="color:red;text-align:center;background:url(x)">a</p>')).toBe(
      '<p class="c" style="text-align:center">a</p>',
    );
  });

  it('allows only inline PNG / JPEG images — nothing remote', () => {
    expect(sanitizeHtml(`<img src="${PNG}" alt="logo">`)).toBe(`<img src="${PNG}" alt="logo" />`);
    expect(sanitizeHtml('<img src="https://tracker.example/x.png">')).toBe('');
    expect(sanitizeHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=">')).toBe('');
    expect(sanitizeHtml('<img src="//cdn.example/x.png">')).toBe('');
  });

  it('keeps http(s) and mailto links, removes javascript:', () => {
    expect(sanitizeHtml('<a href="https://gs-it.ae" target="_blank">x</a>')).toBe('<a href="https://gs-it.ae">x</a>');
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
  });
});

describe('isBlankHtml', () => {
  it('is true without text or images', () => {
    expect(isBlankHtml('<p>&nbsp;</p><p> </p>')).toBe(true);
    expect(isBlankHtml('<p>Hi</p>')).toBe(false);
    expect(isBlankHtml(`<img src="${PNG}">`)).toBe(false);
  });
});
