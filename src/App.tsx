import { Suspense, lazy, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { pageIdSchema, type AppConfigResponse } from '../shared/api.js';
import { AppProvider, createAppServices, useApp, useSettings, type AccountControls } from './app-context.js';
import { AppShell } from './components/AppShell.js';
import { AuthScreen } from './components/AuthScreen.js';
import { Link } from './components/Link.js';
import { SkeletonPage } from './components/Skeleton.js';
import { Spinner } from './components/Spinner.js';
import { Toasts } from './components/Toasts.js';
import { WordDetailPanel } from './components/WordDetailPanel.js';
import { BUTTON_PRIMARY } from './components/ui.js';
import { ApiError, appApi, createAppApi, fetchAppConfig, type ApiAuth, type AppApi } from './lib/api-client.js';
import type { AuthClient } from './lib/auth.js';
import { createLocalStore, createMemoryStore } from './lib/offline/storage.js';
import { PAGE_LOADERS, registerPageData } from './lib/prefetch.js';
import { ROUTES, closeWord, matchRoute, useLocation, wordInQuery, type RouteKey } from './lib/router.js';
import type { SettingsStore } from './lib/settings.js';
// A visit starts on the dashboard, or in a review session; those two are in the first
// download. Every other page is reached from them, so its code arrives when it is opened.
import { DashboardPage } from './pages/DashboardPage.js';
import { ReviewPage } from './pages/ReviewPage.js';

const AddPage = lazy(() => PAGE_LOADERS.add().then((module) => ({ default: module.AddPage })));
const AchievementsPage = lazy(() => PAGE_LOADERS.achievements().then((module) => ({ default: module.AchievementsPage })));
const AdminPage = lazy(() => PAGE_LOADERS.admin().then((module) => ({ default: module.AdminPage })));
const BankPage = lazy(() => PAGE_LOADERS.bank().then((module) => ({ default: module.BankPage })));
const BossPage = lazy(() => PAGE_LOADERS.boss().then((module) => ({ default: module.BossPage })));
const CalendarPage = lazy(() => PAGE_LOADERS.calendar().then((module) => ({ default: module.CalendarPage })));
const ChatPage = lazy(() => PAGE_LOADERS.chat().then((module) => ({ default: module.ChatPage })));
const ChestsPage = lazy(() => PAGE_LOADERS.chests().then((module) => ({ default: module.ChestsPage })));
const CollectionPage = lazy(() => PAGE_LOADERS.collection().then((module) => ({ default: module.CollectionPage })));
const CollectionsPage = lazy(() => PAGE_LOADERS.collections().then((module) => ({ default: module.CollectionsPage })));
const FriendsPage = lazy(() => PAGE_LOADERS.friends().then((module) => ({ default: module.FriendsPage })));
const HelpPage = lazy(() => PAGE_LOADERS.help().then((module) => ({ default: module.HelpPage })));
const ImportPage = lazy(() => PAGE_LOADERS.import().then((module) => ({ default: module.ImportPage })));
const InsightsPage = lazy(() => PAGE_LOADERS.insights().then((module) => ({ default: module.InsightsPage })));
const LeaguePage = lazy(() => PAGE_LOADERS.league().then((module) => ({ default: module.LeaguePage })));
const PlayPage = lazy(() => PAGE_LOADERS.play().then((module) => ({ default: module.PlayPage })));
const PracticePage = lazy(() => PAGE_LOADERS.practice().then((module) => ({ default: module.PracticePage })));
const ProfilePage = lazy(() => PAGE_LOADERS.profile().then((module) => ({ default: module.ProfilePage })));
const PvpPage = lazy(() => PAGE_LOADERS.pvp().then((module) => ({ default: module.PvpPage })));
const SettingsPage = lazy(() => PAGE_LOADERS.settings().then((module) => ({ default: module.SettingsPage })));
const ShopPage = lazy(() => PAGE_LOADERS.shop().then((module) => ({ default: module.ShopPage })));
const WeakWordsPage = lazy(() => PAGE_LOADERS.weak().then((module) => ({ default: module.WeakWordsPage })));

const PAGES: Record<RouteKey, { title: string; render: () => ReactNode }> = {
  dashboard: { title: 'Dashboard', render: () => <DashboardPage /> },
  review: { title: 'Review', render: () => <ReviewPage /> },
  add: { title: 'Add vocabulary', render: () => <AddPage /> },
  import: { title: 'Import', render: () => <ImportPage /> },
  bank: { title: 'Vocabulary bank', render: () => <BankPage /> },
  calendar: { title: 'Calendar', render: () => <CalendarPage /> },
  chat: { title: 'AI Chat', render: () => <ChatPage /> },
  practice: { title: 'Practice', render: () => <PracticePage /> },
  chests: { title: 'Chests', render: () => <ChestsPage /> },
  collections: { title: 'Collections', render: () => <CollectionsPage /> },
  weak: { title: 'Weak words', render: () => <WeakWordsPage /> },
  insights: { title: 'Insights', render: () => <InsightsPage /> },
  settings: { title: 'Settings', render: () => <SettingsPage /> },
  achievements: { title: 'Achievements', render: () => <AchievementsPage /> },
  league: { title: 'League', render: () => <LeaguePage /> },
  friends: { title: 'Friends', render: () => <FriendsPage /> },
  profile: { title: 'Profile', render: () => <ProfilePage /> },
  admin: { title: 'Moderation', render: () => <AdminPage /> },
  shop: { title: 'Shop', render: () => <ShopPage /> },
  collection: { title: 'Collection', render: () => <CollectionPage /> },
  boss: { title: 'Weekly boss', render: () => <BossPage /> },
  play: { title: 'Play', render: () => <PlayPage /> },
  pvp: { title: 'Word duels', render: () => <PvpPage /> },
  help: { title: 'Help', render: () => <HelpPage /> },
};

export interface AppProps {
  /** Given directly with the built-in sample words, which need no account, and in tests. */
  api?: AppApi;
  settings?: SettingsStore;
  /** Given in tests of the account flow; otherwise built from what the server says it uses. */
  auth?: AuthClient;
  /** Builds the API for a signed-in user. Replaceable in tests. */
  apiFor?: (auth: ApiAuth) => AppApi;
  /** Asks the server how people sign in. Replaceable in tests. */
  loadConfig?: () => Promise<AppConfigResponse>;
}

export function App({ api, settings, auth, apiFor, loadConfig }: AppProps) {
  if (auth !== undefined) return <AccountApp auth={auth} settings={settings} apiFor={apiFor} />;
  if (api !== undefined) return <Workspace api={api} settings={settings} account={null} />;
  return <Boot settings={settings} apiFor={apiFor} loadConfig={loadConfig} />;
}

function Splash({ children }: { children?: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      {children ?? (
        <p role="status" className="flex items-center gap-3 text-muted">
          <Spinner className="size-5" />
          Starting…
        </p>
      )}
    </div>
  );
}

type BootState =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'open' }
  | { status: 'accounts'; auth: AuthClient };

/** Finds out from the server whether this deployment has accounts, then starts the right app. */
function Boot({ settings, apiFor, loadConfig = fetchAppConfig }: Pick<AppProps, 'settings' | 'apiFor' | 'loadConfig'>) {
  const [state, setState] = useState<BootState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        // Asked for at the same time as the config, not after it: the sign-in client is
        // needed on the same screen, and waiting for the answer first would add a whole
        // round trip of the chunk's own to the first paint.
        const authModule = import('./lib/supabase-auth.js');
        const [config, { createSupabaseAuth }] = await Promise.all([loadConfig(), authModule]);
        if (config.auth !== 'account') return { status: 'open' } as const;
        if (config.supabase === null) {
          return { status: 'failed', message: 'The server is not configured yet. Open /api/health for the details.' } as const;
        }
        return { status: 'accounts', auth: createSupabaseAuth(config.supabase.url, config.supabase.publicKey) } as const;
      } catch (error) {
        return {
          status: 'failed',
          message: error instanceof ApiError ? error.message : 'The app could not start.',
        } as const;
      }
    })().then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [loadConfig, attempt]);

  if (state.status === 'loading') return <Splash />;
  if (state.status === 'failed') {
    return (
      <Splash>
        <h1 className="font-serif text-2xl font-semibold">Could not start</h1>
        <p role="alert" className="max-w-md text-sm text-muted">
          {state.message}
        </p>
        <button
          type="button"
          className={BUTTON_PRIMARY}
          onClick={() => {
            setState({ status: 'loading' });
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </button>
      </Splash>
    );
  }
  if (state.status === 'accounts') return <AccountApp auth={state.auth} settings={settings} apiFor={apiFor} />;
  return <Workspace api={appApi} settings={settings} account={null} />;
}

/** Shows the sign-in screen until someone is signed in, then that person's own workspace. */
function AccountApp({
  auth,
  settings,
  apiFor = createAppApi,
}: {
  auth: AuthClient;
  settings?: SettingsStore;
  apiFor?: (auth: ApiAuth) => AppApi;
}) {
  const state = useSyncExternalStore(auth.subscribe, auth.getState);
  const [ended, setEnded] = useState(false);

  if (state.status === 'loading') return <Splash />;
  if (state.status === 'signed_out' || state.status === 'recovering') {
    return (
      <div className="pool grid h-dvh place-items-center px-4">
        <AuthScreen
          key={state.status}
          auth={auth}
          recovering={state.status === 'recovering'}
          notice={ended && state.status === 'signed_out' ? 'Your session ended. Sign in again to continue.' : null}
        />
      </div>
    );
  }

  // Keyed by account: a different person starts from nothing, never from what the last one loaded.
  return (
    <SignedIn
      key={state.user.id}
      auth={auth}
      accountId={state.user.id}
      email={state.user.email}
      settings={settings}
      apiFor={apiFor}
      onSessionEnded={() => setEnded(true)}
      onSignedOut={() => setEnded(false)}
    />
  );
}

function SignedIn({
  auth,
  accountId,
  email,
  settings,
  apiFor,
  onSessionEnded,
  onSignedOut,
}: {
  auth: AuthClient;
  accountId: string;
  email: string | null;
  settings?: SettingsStore;
  apiFor: (auth: ApiAuth) => AppApi;
  onSessionEnded: () => void;
  onSignedOut: () => void;
}) {
  const [{ api, account }] = useState(() => ({
    api: apiFor({
      token: (options) => auth.accessToken(options),
      // The server no longer accepts this session: end it here too, and say why on the sign-in screen.
      onRejected: () => {
        onSessionEnded();
        void auth.signOut().catch(() => undefined);
      },
    }),
    account: {
      email,
      signOut: async () => {
        onSignedOut();
        await auth.signOut();
      },
    },
  }));
  return <Workspace api={api} settings={settings} account={account} accountId={accountId} liveMatch={auth.subscribeMatch} />;
}

function Workspace({
  api,
  settings,
  account,
  accountId,
  liveMatch,
}: {
  api: AppApi;
  settings?: SettingsStore;
  account: AccountControls | null;
  /** The account's Realtime connection, for following a duel. */
  liveMatch?: AuthClient['subscribeMatch'];
  /** The signed-in account's id. Without one — the built-in sample words — nothing is kept on the device. */
  accountId?: string;
}) {
  // Created once: the review session, the loaded vocabulary and the outbox behind them outlive any single page.
  const [services] = useState(() =>
    createAppServices(api, settings, account, {
      accountId: accountId ?? 'local',
      ...(liveMatch === undefined ? {} : { liveMatch }),
      // Sample data is nobody's own: it is kept for this visit only, never written to the device.
      store: accountId === undefined ? createMemoryStore() : createLocalStore().store,
    }),
  );
  return (
    <AppProvider value={services}>
      <Root />
    </AppProvider>
  );
}

function Root() {
  const { vocabulary, account, api } = useApp();
  const location = useLocation();
  const route = matchRoute(location.pathname);
  const vocab = useSyncExternalStore(vocabulary.subscribe, vocabulary.getState);
  const { reduceMotion } = useSettings();

  // What hovering a link starts reading for each page: the same reads the page makes, so they are kept for it.
  useEffect(() => {
    registerPageData('dashboard', () => api.fetchAnalytics());
    registerPageData('insights', () => api.fetchAnalytics());
    registerPageData('weak', () => api.fetchWeakWords());
    registerPageData('league', () => api.fetchLeague());
    registerPageData('friends', () => api.fetchFriends());
    registerPageData('shop', () => api.fetchShop());
    registerPageData('collection', () => api.fetchCollection());
    registerPageData('profile', () => api.fetchProfile(null));
  }, [api]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
  }, [reduceMotion]);

  useEffect(() => {
    document.title = route === null ? 'Vocabulary' : `${PAGES[route].title} · Vocabulary`;
  }, [route]);

  const badge = vocab.meta === null ? null : vocab.meta.mode === 'mock' ? 'Demo' : vocab.meta.writesEnabled ? null : 'Read-only';
  // On the Review tab the session's own progress is the truth, so no second count is shown there.
  const reviewCount =
    route === 'review' || vocab.status !== 'ready' ? null : vocab.entries.filter((entry) => entry.reviewable).length;
  const wordId = wordInQuery(location.query);

  return (
    <>
      <AppShell active={route} reviewCount={reviewCount} badge={badge} account={account}>
        {route === null ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
            <h1 className="font-serif text-3xl font-semibold">Page not found</h1>
            <p className="text-muted">There is nothing at this address.</p>
            <Link to={ROUTES.dashboard} className={BUTTON_PRIMARY}>
              Go to the dashboard
            </Link>
          </div>
        ) : (
          // The page's own code may still be on its way; the shell stays, only the page area waits.
          <Suspense
            fallback={
              <div className="mx-auto w-full max-w-3xl p-6">
                <SkeletonPage kind="list" label="Loading" />
              </div>
            }
          >
            {PAGES[route].render()}
          </Suspense>
        )}
      </AppShell>
      {wordId !== null && pageIdSchema.safeParse(wordId).success && (
        <WordDetailPanel key={wordId} entryId={wordId} onClose={closeWord} />
      )}
      <Toasts />
    </>
  );
}
