// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo } from 'react';
import { FilePen, Home as HomeIcon, Mail, Printer, Settings as SettingsIcon, Signature, Waypoints } from 'lucide-react';
import { I18nContext, makeT, setCurrentLang, useT } from './i18n';
import { AppProvider, routeHref, useApp, useApplyTheme, useRoute, type Route } from './store';
import { ConfirmProvider, ToastProvider } from './ui';
import { HomePage } from './pages/Home';
import { SettingsPage } from './pages/Settings';
import { PrintersPage } from './pages/Printers';
import { PlotPage } from './pages/Plot';
import { HandwritingPage } from './pages/Handwriting';
import { LetterPage } from './pages/Letter';
import { EditorPage } from './editor/Editor';
import { Logo, Wordmark } from './components/Brand';
import { SyncReports, SyncStatus } from './components/SyncStatus';
import { AuthGate } from './components/Auth';

function Shell() {
  const app = useApp();
  const route = useRoute();
  const t = useT();
  useApplyTheme(app.settings.theme);
  useEffect(() => {
    document.documentElement.lang = app.settings.language;
  }, [app.settings.language]);
  useEffect(() => {
    const section: Partial<Record<Route['name'], string>> = {
      editor: t('nav.editor'),
      handwriting: t('nav.handwriting'),
      letter: t('nav.letter'),
      plot: t('nav.plot'),
      printers: t('nav.printers'),
      settings: t('nav.settings'),
    };
    const name = section[route.name];
    document.title = name ? `${name} · InkPlot` : 'InkPlot';
  }, [route.name, t]);

  const editorId = route.name === 'editor' ? route.id : (app.lastDocumentId ?? undefined);
  const nav: { route: Route; label: string; icon: React.ReactNode; match: Route['name'] }[] = [
    { route: { name: 'home' }, label: t('nav.home'), icon: <HomeIcon size={18} />, match: 'home' },
    { route: editorId ? { name: 'editor', id: editorId } : { name: 'editor' }, label: t('nav.editor'), icon: <FilePen size={18} />, match: 'editor' },
    { route: { name: 'handwriting' }, label: t('nav.handwriting'), icon: <Signature size={18} />, match: 'handwriting' },
    { route: { name: 'letter' }, label: t('nav.letter'), icon: <Mail size={18} />, match: 'letter' },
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
    case 'letter':
      page = <LetterPage key={route.id ?? 'new'} id={route.id} />;
      break;
    case 'plot':
      page = <PlotPage key={route.printerId} id={route.id} initialPrinter={route.printerId} />;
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
      <nav className="sidebar" aria-label={t('nav.main')}>
        <div className="brand">
          <Logo />
          <Wordmark className="label" height={15} />
        </div>
        {nav.map((n) => (
          <a key={n.match} className="nav-item" href={routeHref(n.route)} aria-current={route.name === n.match ? 'page' : undefined} title={n.label}>
            {n.icon}
            <span className="label">{n.label}</span>
          </a>
        ))}
        <div className="nav-spacer" />
        <SyncStatus />
        <a className="nav-item" href="#/settings" aria-current={route.name === 'settings' ? 'page' : undefined} title={t('nav.settings')}>
          <SettingsIcon size={18} />
          <span className="label">{t('nav.settings')}</span>
        </a>
      </nav>
      <main className="main">{page}</main>
      <SyncReports />
    </div>
  );
}

function LocalizedApp() {
  const { settings } = useApp();
  const i18n = useMemo(() => {
    setCurrentLang(settings.language);
    return { t: makeT(settings.language), lang: settings.language };
  }, [settings.language]);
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
    <AuthGate>
      <AppProvider>
        <LocalizedApp />
      </AppProvider>
    </AuthGate>
  );
}
