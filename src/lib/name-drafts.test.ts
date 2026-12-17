import { describe, expect, it } from 'vitest';
import { pruneDrafts } from './name-drafts';

describe('pruneDrafts', () => {
  it('elimina borradores de medios que ya no existen', () => {
    expect(pruneDrafts({ a: 'uno', b: 'dos' }, ['b', 'c'])).toEqual({ b: 'dos' });
  });
  it('vacío si no queda ninguno', () => {
    expect(pruneDrafts({ a: 'x' }, [])).toEqual({});
  });
});
