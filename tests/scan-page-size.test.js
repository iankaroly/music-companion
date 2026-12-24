import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The marks over a scanned page are placed in fractions of its card. paper.js
// writes a fixed px size on the canvas, so unless the stylesheet outranks an
// inline style the picture keeps its old size after a rotation and every ring
// (and every press) lands on another note.
describe('a scanned page follows its card', () => {
  it('outranks the px size paper.js writes on the canvas', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const rule = html.match(/\.scan-page canvas\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/width:\s*100%\s*!important/);
    expect(rule).toMatch(/height:\s*auto\s*!important/);
  });
});
