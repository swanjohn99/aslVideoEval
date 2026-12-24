export const clips = [
  {name: 'short', seconds: 10, offset: 0},
  {name: 'standard', seconds: 120, offset: 10},
  {name: 'alternate', seconds: 120, offset: 130},
];

export const width = 160;
export const height = 120;
export const fps = 5;

// 7 x 7 x 6 distinct RGB values. Adjacent seconds vary in multiple channels.
export function patch({offset}, second) {
  const index = ((offset + second) * 59) % 294;
  return [12 + 38 * (index % 7), 12 + 38 * (Math.floor(index / 7) % 7),
    12 + 46 * Math.floor(index / 49)];
}
