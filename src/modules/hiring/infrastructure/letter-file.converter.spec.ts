import { bodyOf } from './letter-file.converter.js';

describe('bodyOf (HTML template upload)', () => {
  it('takes the inside of <body> from a whole page, any case and attributes', () => {
    expect(bodyOf('<html><head><title>x</title></head><BODY class="a"><p>Hi</p></BODY></html>')).toBe('<p>Hi</p>');
  });

  it('keeps a fragment as it is, and an unclosed body to the end', () => {
    expect(bodyOf('<p>Only a fragment</p>')).toBe('<p>Only a fragment</p>');
    expect(bodyOf('<body><p>No end')).toBe('<p>No end');
  });

  it('stays fast on crafted input (no backtracking pattern)', () => {
    const crafted = '<body'.repeat(200_000) + '<body>a'.repeat(200_000);
    const started = performance.now();
    bodyOf(crafted);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
