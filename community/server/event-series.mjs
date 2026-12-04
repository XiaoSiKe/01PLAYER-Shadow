const normalizeSeriesName = value => value.normalize('NFKC').trim().replace(/\s+/g, ' ');

export function canonicalSeriesName(value, names) {
  const normalized = normalizeSeriesName(value);
  const key = normalized.toLowerCase();
  return names.find(name => name.toLowerCase() === key) ?? normalized;
}

// Keep names independently of the events that first used them. A later edit may
// move the last event to another series while operators still need the old option.
export function rememberEventSeries(state, historicalAlbums = []) {
  const known = new Map();
  function remember(value) {
    if (typeof value !== 'string') return;
    const name = normalizeSeriesName(value);
    const key = name.toLowerCase();
    if (name && !known.has(key)) known.set(key, name);
  }
  const previous = state.eventSeries || [];
  for (const name of previous) remember(name);
  for (const album of historicalAlbums) remember(album.series);
  for (const event of state.events) {
    remember(event.series);
    remember(event.draft?.series);
  }
  const names = [...known.values()];
  if (!state.eventSeries || names.length !== previous.length || names.some((name, i) => previous[i] !== name)) {
    state.eventSeries = names;
  }
}
