import { describe, expect, it } from 'vitest';
import { formatMenuBarRemaining } from '../src/shared/menu-timer';

describe('menu-bar remaining timer', () => {
  it('formats short and multi-hour allocations with stable digits', () => {
    expect(formatMenuBarRemaining(65_000)).toBe('01:05');
    expect(formatMenuBarRemaining(34_200_000)).toBe('9:30:00');
  });

  it('counts partial positive seconds up and overtime away from zero', () => {
    expect(formatMenuBarRemaining(1)).toBe('00:01');
    expect(formatMenuBarRemaining(-1_999)).toBe('−00:01');
  });
});
