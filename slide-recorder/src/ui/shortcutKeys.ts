const macLayoutKeys = ['A', 'S', 'D', 'F'] as const;

export const isMacPlatform = (platform: string) => /Mac|iPhone|iPad/.test(platform);

export const controlKeyForPlatform = (platform: string) => isMacPlatform(platform) ? 'Control' : 'Ctrl';

export const layoutKeysForPlatform = (position: number, platform: string) => isMacPlatform(platform)
  ? ['Control', 'Shift', macLayoutKeys[position - 1]]
  : ['Ctrl', 'Shift', String(position)];

export const layoutKeyLabelForPlatform = (position: number, platform: string) => layoutKeysForPlatform(position, platform).join('+');
