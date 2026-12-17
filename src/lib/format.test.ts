import { describe, expect, it } from 'vitest';
import { formatSize } from './format';

describe('formatSize', () => {
  it('formatea unidades', () => {
    expect(formatSize(500)).toBe('500 B');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatSize(20 * 1024 ** 3)).toBe('20 GB');
  });
  it('maneja desconocido', () => {
    expect(formatSize(null)).toBe('tamaño desconocido');
  });
});

import { formatDuration, formatSpeed } from './format';

describe('formatDuration / formatSpeed', () => {
  it('formatea duración', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('');
  });
  it('formatea velocidad', () => {
    expect(formatSpeed(1536 * 1024)).toBe('1.5 MB/s');
    expect(formatSpeed(0)).toBe('—');
  });
});
