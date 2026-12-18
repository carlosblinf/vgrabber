import { describe, expect, it } from 'vitest';
import { markdownToHtml } from './markdown.mjs';

describe('markdownToHtml', () => {
  it('converts headings', () => {
    const html = markdownToHtml('# Título\n\n## Sección uno');
    expect(html).toContain('<h1 id="titulo">Título</h1>');
    expect(html).toContain('<h2 id="seccion-uno">Sección uno</h2>');
  });

  it('converts unordered lists', () => {
    expect(markdownToHtml('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  it('converts tables', () => {
    const html = markdownToHtml('| A | B |\n|---|---|\n| 1 | **2** |');
    expect(html).toContain('<th>A</th><th>B</th>');
    expect(html).toContain('<td>1</td><td><strong>2</strong></td>');
  });

  it('escapes HTML', () => {
    const html = markdownToHtml('hola <script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('converts bold, italic and code, escaping code content', () => {
    const html = markdownToHtml('**b** *i* _u_ `<x>`');
    expect(html).toBe('<p><strong>b</strong> <em>i</em> <em>u</em> <code>&lt;x&gt;</code></p>');
  });

  it('converts safe links', () => {
    const html = markdownToHtml('[a](https://example.com/x?a=1&b=2) [m](mailto:a@example.com) [h](#sec)');
    expect(html).toContain('<a href="https://example.com/x?a=1&amp;b=2">a</a>');
    expect(html).toContain('<a href="mailto:a@example.com">m</a>');
    expect(html).toContain('<a href="#sec">h</a>');
  });

  it('does not create links for javascript: or other schemes', () => {
    const html = markdownToHtml('[x](javascript:alert(1)) [y](data:text/html,hi) [z](other.md)');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href');
  });

  it('converts blockquotes', () => {
    expect(markdownToHtml('> nota')).toBe('<blockquote><p>nota</p></blockquote>');
  });
});
