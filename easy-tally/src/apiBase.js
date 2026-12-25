/** Express JSON API — proxied at /easy-tally-api inside TaxOne (Next → Node). */
export const API_BASE = '/easy-tally-api';

export function apiUrl(path) {
  const p = path.startsWith('/') ? path : `/${path}`;
  if (p.startsWith(API_BASE)) return p;
  if (p.startsWith('/api/')) return `${API_BASE}${p.slice(4)}`;
  return `${API_BASE}${p}`;
}

export function isPractiqEmbed() {
  try {
    return import.meta.env?.BASE_URL === '/easy-tally/';
  } catch {
    return false;
  }
}

/** Inside TaxOne shell: hide Easy Tally's own sidebar (parent nav is the only menu). */
export function isChromelessEmbed() {
  if (!isPractiqEmbed()) return false;
  try {
    const chrome = new URLSearchParams(window.location.search).get('chrome');
    return chrome !== '1';
  } catch {
    return true;
  }
}