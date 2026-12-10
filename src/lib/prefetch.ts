/**
 * Starting the next page early. Hovering or touching a link is a strong hint
 * of where the person goes next, so the page's code and its main read are
 * started then, and are usually done by the time the page opens. A page whose
 * data is kept on the device (see `cached-api`) also opens on that copy.
 */
import { matchRoute, type RouteKey } from './router.js';

/** The pages that are not in the first download. `App` builds its lazy pages from these. */
export const PAGE_LOADERS = {
  add: () => import('../pages/AddPage.js'),
  import: () => import('../pages/ImportPage.js'),
  bank: () => import('../pages/BankPage.js'),
  calendar: () => import('../pages/CalendarPage.js'),
  chat: () => import('../pages/ChatPage.js'),
  practice: () => import('../pages/PracticePage.js'),
  chests: () => import('../pages/ChestsPage.js'),
  collections: () => import('../pages/CollectionsPage.js'),
  weak: () => import('../pages/WeakWordsPage.js'),
  insights: () => import('../pages/InsightsPage.js'),
  settings: () => import('../pages/SettingsPage.js'),
  achievements: () => import('../pages/AchievementsPage.js'),
  league: () => import('../pages/LeaguePage.js'),
  friends: () => import('../pages/FriendsPage.js'),
  profile: () => import('../pages/ProfilePage.js'),
  admin: () => import('../pages/AdminPage.js'),
  shop: () => import('../pages/ShopPage.js'),
  collection: () => import('../pages/CollectionPage.js'),
  boss: () => import('../pages/BossPage.js'),
  play: () => import('../pages/PlayPage.js'),
  pvp: () => import('../pages/PvpPage.js'),
  help: () => import('../pages/HelpPage.js'),
};

/** Every page's code; the first-download pages are already there. */
export const PAGE_MODULES: Record<RouteKey, () => Promise<unknown>> = {
  dashboard: () => Promise.resolve(),
  review: () => Promise.resolve(),
  ...PAGE_LOADERS,
};

const WARM_AGAIN_AFTER_MS = 30_000;

const warmers = new Map<RouteKey, () => Promise<unknown>>();
const lastRun = new Map<RouteKey, number>();

/** Tells prefetching which read to start for a page. Set once the API is known. */
export function registerPageData(route: RouteKey, warm: () => Promise<unknown>): void {
  warmers.set(route, warm);
}

/** For tests: forget what ran and what is registered. */
export function resetPrefetch(): void {
  warmers.clear();
  lastRun.clear();
}

/** Starts the page's code and read for a link target. At most once per route every 30 seconds; never throws. */
export function prefetchRoute(href: string): void {
  const route = matchRoute(href.split(/[?#]/)[0] ?? href);
  if (route === null) return;
  const now = Date.now();
  const before = lastRun.get(route);
  if (before !== undefined && now - before < WARM_AGAIN_AFTER_MS) return;
  lastRun.set(route, now);
  const quiet = (start: () => Promise<unknown>) => {
    try {
      start().catch(() => undefined);
    } catch {
      // A prefetch is only a head start.
    }
  };
  quiet(PAGE_MODULES[route]);
  const warm = warmers.get(route);
  if (warm !== undefined) quiet(warm);
}
