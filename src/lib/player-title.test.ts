import { describe, expect, it } from 'vitest';
import {
  isControlText,
  isGenericTitle,
  pickTitle,
  scoreCandidates,
  selectorForHost,
  type GenericContext,
  type PickInput,
  type Rect,
  type TextCandidate,
} from './player-title';

const generic: GenericContext = { hosts: ['192.0.2.10:8943', '192.0.2.10'], siteNames: ['ExamplePlay'] };
const area: Rect = { left: 0, top: 0, width: 1280, height: 720 };

function cand(text: string, over: Partial<TextCandidate> = {}): TextCandidate {
  return { text, fontSize: 14, fontWeight: 400, rect: { left: 40, top: 20, width: 400, height: 24 }, tag: 'div', ...over };
}

const base: PickInput = { players: [], documentTitle: 'ExamplePlay', generic };

describe('isControlText', () => {
  it('detecta controles y tiempos', () => {
    for (const t of ['Calidad', 'Velocidad', 'Audio y subtítulos', '10:47', '1:02:33', '10:47 / 45:00', 'Siguiente episodio', 'Next episode', '1.5x', '720p']) {
      expect(isControlText(t), t).toBe(t === '720p' ? false : true);
    }
  });
  it('no confunde un título con un control', () => {
    expect(isControlText('T1 · E6 · Título de ejemplo de un episodio')).toBe(false);
    expect(isControlText('Velocidad Furiosa')).toBe(false);
  });
});

describe('isGenericTitle', () => {
  it('descarta el nombre del sitio, el host y textos cortos', () => {
    expect(isGenericTitle('ExamplePlay', generic)).toBe(true);
    expect(isGenericTitle('exampleplay', generic)).toBe(true);
    expect(isGenericTitle('192.0.2.10:8943', generic)).toBe(true);
    expect(isGenericTitle('ab', generic)).toBe(true);
    expect(isGenericTitle('www.ejemplo.com', { hosts: ['www.ejemplo.com'], siteNames: [] })).toBe(true);
    expect(isGenericTitle('Ejemplo', { hosts: ['www.ejemplo.com'], siteNames: [] })).toBe(true);
    expect(isGenericTitle('T1 · E6 · Título de ejemplo', generic)).toBe(false);
  });
});

describe('scoreCandidates', () => {
  const title = cand('T1 · E6 · Título de ejemplo de un episodio', { fontSize: 24, fontWeight: 700 });
  it('elige el título grande arriba y no los controles', () => {
    const list = [
      cand('Calidad', { fontSize: 28, rect: { left: 1100, top: 30, width: 80, height: 20 } }),
      cand('10:47', { fontSize: 30 }),
      cand('Siguiente episodio', { fontSize: 30 }),
      cand('ExamplePlay', { fontSize: 40 }),
      title,
    ];
    const res = scoreCandidates(list, area, generic);
    expect(res[0]?.text).toBe('T1 · E6 · Título de ejemplo de un episodio');
    expect(res).toHaveLength(1);
  });
  it('ignora textos fuera del cuarto superior, interactivos, ocultos, cortos o largos', () => {
    const list = [
      cand('Texto abajo del player', { fontSize: 30, rect: { left: 40, top: 600, width: 300, height: 20 } }),
      cand('Un botón con texto largo', { fontSize: 30, tag: 'button' }),
      cand('Item de menú largo', { fontSize: 30, interactive: true }),
      cand('Oculto por aria largo', { fontSize: 30, ariaHidden: true }),
      cand('Rol botón largo', { fontSize: 30, role: 'button' }),
      cand('ab', { fontSize: 30 }),
      cand('x'.repeat(151), { fontSize: 30 }),
      cand('Fuera del área', { fontSize: 30, rect: { left: 2000, top: 20, width: 100, height: 20 } }),
    ];
    expect(scoreCandidates(list, area, generic)).toEqual([]);
  });
  it('desempata por cercanía al borde superior', () => {
    const a = cand('Título cerca arriba', { rect: { left: 40, top: 10, width: 300, height: 20 } });
    const b = cand('Título un poco más abajo', { rect: { left: 40, top: 120, width: 300, height: 20 } });
    expect(scoreCandidates([b, a], area, generic).map((c) => c.text)).toEqual(['Título cerca arriba', 'Título un poco más abajo']);
  });
  it('prefiere la fuente mayor', () => {
    const small = cand('Subtítulo del episodio', { fontSize: 14, rect: { left: 40, top: 10, width: 300, height: 20 } });
    const big = cand('Título grande del episodio', { fontSize: 26, rect: { left: 40, top: 60, width: 300, height: 30 } });
    expect(scoreCandidates([small, big], area, generic)[0]?.text).toBe('Título grande del episodio');
  });
});

describe('pickTitle', () => {
  const players = [{ area, candidates: [cand('Episodio del player', { fontSize: 22 })] }];
  it('el selector por host tiene prioridad sobre la heurística', () => {
    const r = pickTitle({ ...base, players, selectorText: 'Título del selector', ogTitle: 'og' });
    expect(r).toMatchObject({ title: 'Título del selector', source: 'selector' });
  });
  it('un selector con texto genérico cae a la heurística', () => {
    expect(pickTitle({ ...base, players, selectorText: 'ExamplePlay' }).source).toBe('heuristic');
  });
  it('usa la heurística y devuelve diagnóstico', () => {
    const r = pickTitle({ ...base, players, ogTitle: 'Titulo og' });
    expect(r).toMatchObject({ title: 'Episodio del player', source: 'heuristic' });
    expect(r.top[0]?.text).toBe('Episodio del player');
  });
  it('sin player: og:title, luego twitter:title, luego h1, luego document.title', () => {
    expect(pickTitle({ ...base, ogTitle: 'Título og' })).toMatchObject({ title: 'Título og', source: 'og' });
    expect(pickTitle({ ...base, ogTitle: 'ExamplePlay', twitterTitle: 'Título tw' })).toMatchObject({ title: 'Título tw', source: 'og' });
    expect(pickTitle({ ...base, h1Texts: ['ExamplePlay', 'Mi h1'] })).toMatchObject({ title: 'Mi h1', source: 'h1' });
    expect(pickTitle({ ...base, documentTitle: 'Título del documento' })).toMatchObject({ title: 'Título del documento', source: 'document.title' });
  });
  it('si todo es genérico cae a document.title', () => {
    expect(pickTitle({ ...base, ogTitle: 'ExamplePlay', h1Texts: ['ExamplePlay'] })).toMatchObject({ title: 'ExamplePlay', source: 'document.title' });
  });
});

describe('selectorForHost', () => {
  const map = { '192.0.2.10:8943': '.t', 'ejemplo.com': 'h2' };
  it('busca por host con puerto y por hostname', () => {
    expect(selectorForHost('192.0.2.10:8943', map)).toBe('.t');
    expect(selectorForHost('ejemplo.com:8080', map)).toBe('h2');
    expect(selectorForHost('otro.com', map)).toBeUndefined();
  });
});
