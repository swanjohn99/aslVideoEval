export function stagingGroups(now) {
  // Keep boundaries well outside a run, even in timezones on opposite sides of midnight.
  const date = days => new Date(now + days * 86_400_000).toISOString().slice(0, 10);
  return [
    {name: 'Draft', count: 6},
    {name: 'Current published', count: 6, start: date(-60), end: date(60)},
    {name: 'Future published', count: 6, start: date(120), end: date(240)},
    {name: 'Recently inactive', count: 6, start: date(-240), end: date(-120)},
    {name: 'Older inactive', count: 6, start: date(-600), end: date(-480)},
  ];
}
