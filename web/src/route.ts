/** Hash routing, so reload and the phone's back button keep the page. */
import { useEffect, useState } from 'react';

export type Page = 'home' | 'graphs' | 'rules' | 'devices' | 'device' | 'events' | 'settings';

export interface Route {
  page: Page;
  arg: string | null;
}

const PAGES: Page[] = ['home', 'graphs', 'rules', 'devices', 'device', 'events', 'settings'];

function parse(): Route {
  const [page, arg] = window.location.hash.replace(/^#\/?/, '').split('/');
  return {
    page: PAGES.includes(page as Page) ? (page as Page) : 'home',
    arg: arg ? decodeURIComponent(arg) : null,
  };
}

export function go(page: Page, arg?: string): void {
  window.location.hash = `#/${page}${arg ? `/${encodeURIComponent(arg)}` : ''}`;
  window.scrollTo(0, 0);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const update = () => setRoute(parse());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}
