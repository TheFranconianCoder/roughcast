export type Route =
  | { name: 'library' }
  | { name: 'record' }
  | { name: 'settings' }
  | { name: 'take'; id: string }
  | { name: 'edit'; id: string }
  | { name: 'composition'; id: string };

function parse(hash: string): Route {
  const path = (hash || '').replace(/^#/, '') || '/';
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'library' };
  if (parts[0] === 'record') return { name: 'record' };
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'take' && parts[1]) {
    const id = decodeURIComponent(parts[1]);
    if (parts[2] === 'edit') return { name: 'edit', id };
    return { name: 'take', id };
  }
  if (parts[0] === 'composition' && parts[1]) {
    return { name: 'composition', id: decodeURIComponent(parts[1]) };
  }
  return { name: 'library' };
}

let current = $state<Route>(parse(typeof window === 'undefined' ? '' : window.location.hash));

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    current = parse(window.location.hash);
  });
}

export function route(): Route {
  return current;
}

export function navigate(path: string): void {
  const target = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') return;
  if (window.location.hash === `#${target}`) {
    current = parse(window.location.hash);
    return;
  }
  window.location.hash = target;
}
