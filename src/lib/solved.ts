// IDs are shared across topics. Totals always come from the current catalog.
const key = 'sdpg:leetcode:v1';

function read(): Set<number> {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(ids)) return new Set(ids.filter(Number.isSafeInteger));
  } catch { /* Missing storage or an invalid snapshot starts empty. */ }
  return new Set();
}

export function trackSolved(update: (ids: Set<number>) => void) {
  const refresh = () => update(read());
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) refresh();
  });
  window.addEventListener('pageshow', refresh);
  refresh();

  return (id: number, checked: boolean) => {
    const ids = read();
    if (checked) ids.add(id);
    else ids.delete(id);
    try {
      localStorage.setItem(key, JSON.stringify([...ids]));
    } catch {
      refresh();
      return false;
    }
    update(ids);
    return true;
  };
}
