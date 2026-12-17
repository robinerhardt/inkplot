// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo } from 'react';
import { FilePen, Home as HomeIcon, Printer, Settings as SettingsIcon, Signature, Waypoints } from 'lucide-react';
import { I18nContext, makeT, useT } from './i18n';
import { AppProvider, routeHref, useApp, useApplyTheme, useRoute, type Route } from './store';
import { ConfirmProvider, ToastProvider } from './ui';
import { HomePage } from './pages/Home';
import { SettingsPage } from './pages/Settings';
import { PrintersPage } from './pages/Printers';
import { PlotPage } from './pages/Plot';
import { HandwritingPage } from './pages/Handwriting';
import { EditorPage } from './editor/Editor';
import { MARK, SMALL_MARK } from './brand';

export function Logo({ size = 26 }: { size?: number }) {
  // Below 40 px the travel line turns to noise: use the simplified mark, as the favicon does.
  const small = size < 40;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${MARK.size} ${MARK.size}`} aria-hidden="true">
      <rect width={MARK.size} height={MARK.size} rx={MARK.cornerRadius} fill="var(--accent)" />
      <g fill="none" stroke="var(--accent-text)" strokeLinecap="round" strokeLinejoin="round">
        <path d={MARK.stroke} strokeWidth={small ? SMALL_MARK.strokeWidth : MARK.strokeWidth} />
        {!small && <path d={MARK.travel} strokeWidth={MARK.travelWidth} strokeOpacity={MARK.travelOpacity} strokeDasharray={MARK.travelDash} />}
      </g>
      <circle cx={MARK.dot.cx} cy={MARK.dot.cy} r={small ? SMALL_MARK.dotR : MARK.dot.r} fill="var(--accent-text)" />
    </svg>
  );
}

function Shell() {
  const app = useApp();
  const route = useRoute();
  const t = useT();
  useApplyTheme(app.settings.theme);
  useEffect(() => {
    document.documentElement.lang = app.settings.language;
  }, [app.settings.language]);

  const editorId = route.name === 'editor' ? route.id : (app.lastDocumentId ?? undefined);
  const nav: { route: Route; label: string; icon: React.ReactNode; match: Route['name'] }[] = [
    { route: { name: 'home' }, label: t('nav.home'), icon: <HomeIcon size={18} />, match: 'home' },
    { route: editorId ? { name: 'editor', id: editorId } : { name: 'editor' }, label: t('nav.editor'), icon: <FilePen size={18} />, match: 'editor' },
    { route: { name: 'handwriting' }, label: t('nav.handwriting'), icon: <Signature size={18} />, match: 'handwriting' },
    { route: editorId ? { name: 'plot', id: editorId } : { name: 'plot' }, label: t('nav.plot'), icon: <Waypoints size={18} />, match: 'plot' },
    { route: { name: 'printers' }, label: t('nav.printers'), icon: <Printer size={18} />, match: 'printers' },
  ];

  let page: React.ReactNode;
  switch (route.name) {
    case 'home':
      page = <HomePage />;
      break;
    case 'editor':
      page = <EditorPage key={route.id ?? 'none'} id={route.id} />;
      break;
    case 'handwriting':
      page = <HandwritingPage id={route.id} />;
      break;
    case 'plot':
      page = <PlotPage id={route.id} />;
      break;
    case 'printers':
      page = <PrintersPage id={route.id} />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
  }

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <Logo />
          <span className="label">InkPlot</span>
        </div>
        {nav.map((n) => (
          <a key={n.match} className="nav-item" href={routeHref(n.route)} aria-current={route.name === n.match ? 'page' : undefined} title={n.label}>
            {n.icon}
            <span className="label">{n.label}</span>
          </a>
        ))}
        <div className="nav-spacer" />
        <a className="nav-item" href="#/settings" aria-current={route.name === 'settings' ? 'page' : undefined} title={t('nav.settings')}>
          <SettingsIcon size={18} />
          <span className="label">{t('nav.settings')}</span>
        </a>
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}

function LocalizedApp() {
  const { settings } = useApp();
  const i18n = useMemo(() => ({ t: makeT(settings.language), lang: settings.language }), [settings.language]);
  return (
    <I18nContext.Provider value={i18n}>
      <ToastProvider>
        <ConfirmProvider>
          <Shell />
        </ConfirmProvider>
      </ToastProvider>
    </I18nContext.Provider>
  );
}

export function App() {
  return (
    <AppProvider>
      <LocalizedApp />
    </AppProvider>
  );
}
