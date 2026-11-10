import { describe, expect, it } from 'vitest';
import { controlKeyForPlatform, layoutKeyLabelForPlatform, layoutKeysForPlatform } from './shortcutKeys';

describe('keyboard shortcut labels', () => {
  it('uses Control+Shift+A/S/D/F on macOS', () => {
    expect([1, 2, 3, 4].map((position) => layoutKeyLabelForPlatform(position, 'MacIntel'))).toEqual([
      'Control+Shift+A',
      'Control+Shift+S',
      'Control+Shift+D',
      'Control+Shift+F',
    ]);
    expect(layoutKeysForPlatform(1, 'MacIntel').join(' plus ')).toBe('Control plus Shift plus A');
    expect(controlKeyForPlatform('MacIntel')).toBe('Control');
  });

  it('keeps Ctrl+Shift+1–4 on Windows', () => {
    expect([1, 2, 3, 4].map((position) => layoutKeyLabelForPlatform(position, 'Win32'))).toEqual([
      'Ctrl+Shift+1',
      'Ctrl+Shift+2',
      'Ctrl+Shift+3',
      'Ctrl+Shift+4',
    ]);
    expect(controlKeyForPlatform('Win32')).toBe('Ctrl');
  });
});
