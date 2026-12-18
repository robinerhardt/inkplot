// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BringToFront,
  Circle,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  FilePen,
  FileSignature,
  FileUp,
  Grid3x3,
  Group,
  Hand,
  History,
  Lock,
  Magnet,
  MousePointer2,
  PenLine,
  Redo2,
  Route,
  Ruler,
  Scissors,
  SendToBack,
  Signature,
  Slash,
  Square,
  Trash2,
  Type,
  Undo2,
  Ungroup,
  Waypoints,
} from 'lucide-react';
import {
  collectPlotPaths,
  DEFAULT_FONT_ID,
  identityTransform,
  importSvg,
  newId,
  signatureInk,
  optimizePaths,
  type DocObject,
  type FontRef,
  type InkDocument,
  type InkObject,
  type Layer,
  type Page,
  type Pen,
} from '@inkplot/core';
import { api, ApiError, AUTH_RESTORED_EVENT } from '../api';
import { useT } from '../i18n';
import { navigate, useApp } from '../store';
import { ContextMenu, Empty, errorMessage, Notice, pickFile, useToast, type MenuEntry } from '../ui';
import { ImportDialog, firstHandwritingFont, type ImportTarget } from '../components/ImportDialog';
import { NewDocumentDialog } from '../components/NewDocument';
import { DocumentVersion, VersionHistoryDialog } from '../components/VersionHistory';
import { Canvas, type CanvasHandle, type Tool } from './Canvas';
import { useEditorState, type EditorApi } from './history';
import { Inspector } from './Inspector';
import { LayersPanel, PagesPanel } from './Panels';
import { AssignStrokesDialog } from './AssignStrokes';
import { isComposing, isEnter } from '../keys';
import { InsertSignatureDialog, inkStrokesOnPage, NewSignatureDialog } from '../components/Signatures';
import {
  addObjects,
  arrangeObjects,
  deleteObjects,
  duplicateObjects,
  editableIds,
  groupObjects,
  mapObjects,
  moveObject,
  selectedObjects,
  touch,
  ungroupObjects,
  updatePage,
  type Arrange,
} from './model';

/** In-app clipboard (objects keep full fidelity; system clipboard is used for SVG/images on paste). */
let clipboard: { objects: DocObject[]; pens: Pen[] } | null = null;

export function EditorPage({ id }: { id?: string }) {
  const t = useT();
  const app = useApp();
  const [doc, setDoc] = useState<InkDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const { setLastDocumentId } = app;

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api.documents
      .get(id)
      .then((d) => {
        if (cancelled) return;
        setDoc(d);
        setLastDocumentId(d.id);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setLastDocumentId(null);
        setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [id, setLastDocumentId]);

  if (!id || error) {
    return (
      <div className="page-scroll">
        <div className="page-inner">
          {error && <Notice kind="err">{error}</Notice>}
          <Empty icon={<FilePen size={40} />} title={t('editor.noDocument')} hint={t('editor.noDocumentHint')}>
            <div className="btn-row">
              <button className="btn primary" onClick={() => setNewOpen(true)}>
                {t('home.newDocument')}
              </button>
              <a className="btn" href="#/">
                {t('nav.home')}
              </a>
            </div>
          </Empty>
          {newOpen && <NewDocumentDialog onClose={() => setNewOpen(false)} />}
        </div>
      </div>
    );
  }
  if (!doc) return <div className="empty">{t('common.loading')}</div>;
  return <EditorView initial={doc} />;
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

function EditorView({ initial }: { initial: InkDocument }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const ed = useEditorState(initial);
  const { state } = ed;
  const { doc, pageIndex, selection } = state;
  const page = doc.pages[pageIndex]!;
  const [tool, setTool] = useState<Tool>('select');
  const [showGrid, setShowGrid] = useState(() => localStorage.getItem('inkplot.grid') === '1');
  const [snap, setSnap] = useState(() => localStorage.getItem('inkplot.snap') !== '0');
  const [showRulers, setShowRulers] = useState(() => localStorage.getItem('inkplot.rulers') !== '0');
  const [plotView, setPlotView] = useState(false);
  const [activePenId, setActivePenId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [assign, setAssign] = useState<InkObject[] | null>(null);
  const [signing, setSigning] = useState(false);
  const [newSignature, setNewSignature] = useState<number[][][] | null>(null);
  const [textFocus, setTextFocus] = useState<{ id: string; n: number } | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [historyOpen, setHistoryOpen] = useState(false);
  const canvasRef = useRef<CanvasHandle>(null);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);
  const savedRevision = useRef(0);
  const saving = useRef<Promise<void> | null>(null);

  useEffect(() => localStorage.setItem('inkplot.grid', showGrid ? '1' : '0'), [showGrid]);
  useEffect(() => localStorage.setItem('inkplot.snap', snap ? '1' : '0'), [snap]);
  useEffect(() => localStorage.setItem('inkplot.rulers', showRulers ? '1' : '0'), [showRulers]);

  const defaultFont: FontRef = useMemo(() => firstHandwritingFont(app.profiles) ?? { kind: 'single-line', fontId: DEFAULT_FONT_ID }, [app.profiles]);

  /* ---------- Autosave ---------- */

  const save = useCallback(async () => {
    const s = stateRef.current;
    if (s.gestureBase || s.revision === savedRevision.current) return;
    const rev = s.revision;
    setSaveState('saving');
    const run = (async () => {
      try {
        await api.documents.put(s.doc.id, touch(s.doc));
        savedRevision.current = Math.max(savedRevision.current, rev);
        setSaveState(stateRef.current.revision === savedRevision.current ? 'saved' : 'dirty');
      } catch (e) {
        setSaveState('error');
        toast(`${t('editor.saveError')}: ${errorMessage(e)}`, 'err');
      }
    })();
    saving.current = run;
    await run;
  }, [t, toast]);

  useEffect(() => {
    if (state.revision === savedRevision.current || state.gestureBase) return;
    setSaveState('dirty');
    const h = setTimeout(() => void save(), 800);
    return () => clearTimeout(h);
  }, [state.revision, state.gestureBase, save]);

  // A save refused because the login had ended: try again as soon as the user logged in.
  useEffect(() => {
    const retry = () => void save();
    window.addEventListener(AUTH_RESTORED_EVENT, retry);
    return () => window.removeEventListener(AUTH_RESTORED_EVENT, retry);
  }, [save]);

  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (stateRef.current.revision !== savedRevision.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', before);
    return () => {
      window.removeEventListener('beforeunload', before);
      void save().then(() => app.refreshDocuments());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Commands ---------- */

  const sel = useMemo(() => selectedObjects(page, selection), [page, selection]);
  const editable = useMemo(() => editableIds(page, selection), [page, selection]);
  const layerLocked = page.layers.find((l) => l.id === state.layerId)?.locked ?? false;

  const insertObjects = useCallback(
    (objs: DocObject[], pens: Pen[] = []) => {
      if (!objs.length) return;
      const s = stateRef.current;
      const target = s.doc.pages[s.pageIndex]!.layers.find((l) => l.id === s.layerId);
      if (target?.locked) {
        toast(t('editor.layerLocked'), 'err');
        return;
      }
      ed.change(
        (d, st) => {
          const withPens = pens.length ? { ...d, pens: [...d.pens, ...pens.filter((p) => !d.pens.some((x) => x.id === p.id))] } : d;
          return updatePage(withPens, st.pageIndex, (p) => addObjects(p, st.layerId, objs));
        },
        { selection: objs.map((o) => o.id) },
      );
    },
    [ed, t, toast],
  );

  const cmd = useMemo(() => {
    const ids = () => editableIds(stateRef.current.doc.pages[stateRef.current.pageIndex]!, stateRef.current.selection);
    return {
      del: () => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => deleteObjects(p, ids())), { selection: [] }),
      copy: () => {
        const s = stateRef.current;
        const objs = selectedObjects(s.doc.pages[s.pageIndex]!, s.selection);
        if (!objs.length) return;
        const penIds = new Set<string>();
        const visit = (o: DocObject) => {
          if (o.penId) penIds.add(o.penId);
          if (o.type === 'group') o.children.forEach(visit);
        };
        objs.forEach(visit);
        clipboard = { objects: structuredClone(objs), pens: s.doc.pens.filter((p) => penIds.has(p.id)) };
      },
      paste: () => {
        if (!clipboard) return;
        const sameDoc = stateRef.current.doc.pages.some((p) => p.layers.some((l) => l.objects.some((o) => clipboard!.objects.some((c) => c.id === o.id))));
        insertObjects(duplicateObjects(clipboard.objects, sameDoc ? 5 : 0), clipboard.pens);
      },
      duplicate: () => {
        const s = stateRef.current;
        const objs = selectedObjects(s.doc.pages[s.pageIndex]!, s.selection);
        if (objs.length) insertObjects(duplicateObjects(objs, 5));
      },
      selectAll: () => {
        const s = stateRef.current;
        const p = s.doc.pages[s.pageIndex]!;
        ed.select(p.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects.filter((o) => !o.hidden && !o.locked).map((o) => o.id)));
      },
      group: () => {
        const gid = newId('grp');
        ed.change((d, s) => updatePage(d, s.pageIndex, (p) => groupObjects(p, s.selection, app.resolver, gid).page), { selection: [gid] });
      },
      ungroup: () => {
        const s = stateRef.current;
        const p = s.doc.pages[s.pageIndex]!;
        const e = editableIds(p, s.selection);
        const childIds = selectedObjects(p, s.selection).flatMap((o) => (o.type === 'group' && e.has(o.id) ? o.children.map((c) => c.id) : []));
        if (!childIds.length) return;
        ed.change((d, st) => updatePage(d, st.pageIndex, (pg) => ungroupObjects(pg, st.selection).page), { selection: childIds });
      },
      arrange: (how: Arrange) => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => arrangeObjects(p, ids(), how))),
      nudge: (dx: number, dy: number) => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => mapObjects(p, ids(), (o) => moveObject(o, dx, dy))), { key: 'nudge' }),
      setFlag: (flag: 'locked' | 'hidden', value: boolean) =>
        ed.change((d, s) =>
          updatePage(d, s.pageIndex, (p) =>
            mapObjects(p, new Set(s.selection), (o) => {
              const n = { ...o };
              if (value) n[flag] = true;
              else delete n[flag];
              return n;
            }),
          ),
        ),
    };
  }, [ed, insertObjects, app.resolver]);

  /* ---------- Keyboard ---------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (document.querySelector('.overlay')) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) ed.redo();
        else ed.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        ed.redo();
      } else if (mod && k === 'c') {
        cmd.copy();
      } else if (mod && k === 'x') {
        cmd.copy();
        cmd.del();
      } else if (mod && k === 'd') {
        e.preventDefault();
        cmd.duplicate();
      } else if (mod && k === 'a') {
        e.preventDefault();
        cmd.selectAll();
      } else if (mod && k === 'g') {
        e.preventDefault();
        if (e.shiftKey) cmd.ungroup();
        else cmd.group();
      } else if (mod && (k === '=' || k === '+')) {
        e.preventDefault();
        canvasRef.current?.zoomBy(1.25);
      } else if (mod && k === '-') {
        e.preventDefault();
        canvasRef.current?.zoomBy(0.8);
      } else if (mod && k === '0') {
        e.preventDefault();
        canvasRef.current?.fit();
      } else if (mod) {
        return;
      } else if (k === 'delete' || k === 'backspace') {
        e.preventDefault();
        cmd.del();
      } else if (k.startsWith('arrow')) {
        if (!stateRef.current.selection.length) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
        const dx = k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0;
        const dy = k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0;
        cmd.nudge(dx, dy);
      } else if (k === 'escape') {
        ed.select([]);
        setTool('select');
      } else if (k === ']') cmd.arrange(e.shiftKey ? 'front' : 'forward');
      else if (k === '[') cmd.arrange(e.shiftKey ? 'back' : 'backward');
      else if (k === 'pagedown') ed.setPage(stateRef.current.pageIndex + 1);
      else if (k === 'pageup') ed.setPage(stateRef.current.pageIndex - 1);
      else {
        const tools: Record<string, Tool> = { v: 'select', h: 'pan', p: 'pen', l: 'line', r: 'rect', o: 'ellipse', t: 'text' };
        if (tools[k]) setTool(tools[k]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ed, cmd]);

  // Paste: SVG markup or PNG/JPEG from the system clipboard, otherwise the in-app clipboard.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (document.querySelector('.overlay')) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => /^image\/(png|jpeg|svg\+xml)$/.test(f.type));
      if (file) {
        e.preventDefault();
        setImportFile(file);
        return;
      }
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) {
        e.preventDefault();
        try {
          const s = stateRef.current;
          const r = importSvg(text, { pens: s.doc.pens });
          const pg = s.doc.pages[s.pageIndex]!;
          insertObjects([{ ...r.group, transform: identityTransform(pg.margins.left, pg.margins.top) }], r.pens.filter((p) => !s.doc.pens.some((x) => x.id === p.id)));
        } catch (err) {
          toast(errorMessage(err), 'err');
        }
        return;
      }
      if (clipboard) {
        e.preventDefault();
        cmd.paste();
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [cmd, insertObjects, toast]);

  /* ---------- Plot preview ---------- */

  const plot = useMemo(() => {
    if (!plotView) return null;
    try {
      const c = collectPlotPaths(doc, pageIndex, app.resolver);
      return { paths: optimizePaths(c.paths).paths, pens: c.pens };
    } catch {
      return { paths: [], pens: [] };
    }
  }, [plotView, doc, pageIndex, app.resolver]);

  const importTarget: ImportTarget = {
    doc,
    pageIndex,
    insert: insertObjects,
    addPages: (pages: Page[], pens: Pen[]) => {
      const first = stateRef.current.doc.pages.length;
      ed.change((d) => ({ ...d, pens: [...d.pens, ...pens], pages: [...d.pages, ...pages] }), { pageIndex: first, selection: [] });
    },
    addLayersBelow: (layers: Layer[], pens: Pen[]) => {
      ed.change(
        (d, st) =>
          updatePage({ ...d, pens: [...d.pens, ...pens.filter((p) => !d.pens.some((x) => x.id === p.id))] }, st.pageIndex, (p) => ({
            ...p,
            layers: [...layers, ...p.layers],
          })),
        { selection: [] },
      );
    },
    defaultFont,
  };

  /* ---------- Context menu ---------- */

  const inks = sel.filter((o): o is InkObject => o.type === 'ink');
  const menuItems: MenuEntry[] = [
    { label: t('editor.cut'), icon: <Scissors size={14} />, shortcut: '⌘X', disabled: !editable.size, onSelect: () => (cmd.copy(), cmd.del()) },
    { label: t('editor.copy'), icon: <Copy size={14} />, shortcut: '⌘C', disabled: !sel.length, onSelect: cmd.copy },
    { label: t('editor.paste'), icon: <ClipboardPaste size={14} />, shortcut: '⌘V', disabled: !clipboard || layerLocked, onSelect: cmd.paste },
    { label: t('common.duplicate'), icon: <CopyPlus size={14} />, shortcut: '⌘D', disabled: !sel.length || layerLocked, onSelect: cmd.duplicate },
    { label: t('common.delete'), icon: <Trash2 size={14} />, shortcut: '⌫', disabled: !editable.size, danger: true, onSelect: cmd.del },
    'separator',
    { label: t('editor.group'), icon: <Group size={14} />, shortcut: '⌘G', disabled: editable.size < 2, onSelect: cmd.group },
    { label: t('editor.ungroup'), icon: <Ungroup size={14} />, shortcut: '⇧⌘G', disabled: !sel.some((o) => o.type === 'group' && editable.has(o.id)), onSelect: cmd.ungroup },
    { label: t('editor.bringToFront'), icon: <BringToFront size={14} />, shortcut: '⇧]', disabled: !editable.size, onSelect: () => cmd.arrange('front') },
    { label: t('editor.bringForward'), shortcut: ']', disabled: !editable.size, onSelect: () => cmd.arrange('forward') },
    { label: t('editor.sendBackward'), shortcut: '[', disabled: !editable.size, onSelect: () => cmd.arrange('backward') },
    { label: t('editor.sendToBack'), icon: <SendToBack size={14} />, shortcut: '⇧[', disabled: !editable.size, onSelect: () => cmd.arrange('back') },
    'separator',
    { label: t('editor.lock'), icon: <Lock size={14} />, disabled: !sel.length, onSelect: () => cmd.setFlag('locked', true) },
    { label: t('editor.unlock'), disabled: !sel.some((o) => o.locked), onSelect: () => cmd.setFlag('locked', false) },
    { label: t('editor.hide'), icon: <EyeOff size={14} />, disabled: !sel.length, onSelect: () => cmd.setFlag('hidden', true) },
    'separator',
    { label: t('editor.addToProfile'), icon: <Signature size={14} />, disabled: !inks.length, onSelect: () => setAssign(inks) },
    { label: t('sig.saveAs'), icon: <FileSignature size={14} />, disabled: !inks.length || inks.some((o) => o.signature), onSelect: () => setNewSignature(inkStrokesOnPage(inks)) },
    { label: t('editor.selectAll'), shortcut: '⌘A', onSelect: cmd.selectAll },
  ];

  const toolButtons: { tool: Tool; icon: React.ReactNode; label: string }[] = [
    { tool: 'select', icon: <MousePointer2 size={17} />, label: t('editor.tool.select') },
    { tool: 'pan', icon: <Hand size={17} />, label: t('editor.tool.pan') },
    { tool: 'pen', icon: <PenLine size={17} />, label: t('editor.tool.pen') },
    { tool: 'line', icon: <Slash size={17} />, label: t('editor.tool.line') },
    { tool: 'rect', icon: <Square size={17} />, label: t('editor.tool.rect') },
    { tool: 'ellipse', icon: <Circle size={17} />, label: t('editor.tool.ellipse') },
    { tool: 'text', icon: <Type size={17} />, label: t('editor.tool.text') },
  ];

  // Without the server, saving keeps the document on this device until it is back (offline.ts).
  const savedLabel = app.sync.reachable === false && app.sync.pending ? t('editor.savedHere') : t('editor.saved');
  const saveLabel = { saved: savedLabel, dirty: t('editor.unsaved'), saving: t('editor.saving'), error: t('editor.saveError') }[saveState];

  return (
    <div
      className="editor"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        if (f) {
          e.preventDefault();
          setImportFile(f);
        }
      }}
    >
      <h1 className="sr-only">{t('nav.editor')} · {doc.name}</h1>
      <div className="editor-top" role="toolbar" aria-label={t('nav.editor')}>
        <button className="btn small ghost" data-testid="library" onClick={async()=>{await save();if(stateRef.current.revision===savedRevision.current)navigate({name:'home'});}}>‹ {t('flow.library')}</button>
        <input
          className="title-input"
          value={doc.name}
          aria-label={t('common.name')}
          maxLength={200}
          onChange={(e) => {
            const v = e.currentTarget.value;
            ed.change((d) => ({ ...d, name: v }), { key: 'docname' });
          }}
          onKeyDown={(e) => isEnter(e) && e.currentTarget.blur()}
        />
        <div className="toolbar-group">
          <button className="icon-btn" title={`${t('editor.undo')} (⌘Z)`} aria-label={t('editor.undo')} disabled={!state.past.length} onClick={ed.undo}>
            <Undo2 size={17} />
          </button>
          <button className="icon-btn" title={`${t('editor.redo')} (⇧⌘Z)`} aria-label={t('editor.redo')} disabled={!state.future.length} onClick={ed.redo}>
            <Redo2 size={17} />
          </button>
          <button className="icon-btn" title={t('history.title')} aria-label={t('history.title')} onClick={() => setHistoryOpen(true)} data-testid="open-history">
            <History size={17} />
          </button>
        </div>
        <div className="toolbar-group" role="group" aria-label={t('editor.tools')}>
          {toolButtons.map((b) => (
            <button
              key={b.tool}
              className="icon-btn"
              aria-pressed={tool === b.tool}
              title={b.label}
              aria-label={b.label}
              disabled={plotView && b.tool !== 'select' && b.tool !== 'pan'}
              onClick={() => setTool(b.tool)}
            >
              {b.icon}
            </button>
          ))}
          {doc.pens.length > 1 && (
            <select className="input small" style={{ width: 120, marginLeft: 4 }} value={activePenId ?? ''} onChange={(e) => setActivePenId(e.currentTarget.value || null)} aria-label={t('editor.pen')} title={t('editor.pen')}>
              <option value="">{doc.pens[0]!.name}</option>
              {doc.pens.slice(1).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="toolbar-group">
          <button className="icon-btn" aria-pressed={showGrid} title={t('editor.grid')} aria-label={t('editor.grid')} onClick={() => setShowGrid((v) => !v)}>
            <Grid3x3 size={17} />
          </button>
          <button className="icon-btn" aria-pressed={snap} title={t('editor.snap')} aria-label={t('editor.snap')} onClick={() => setSnap((v) => !v)}>
            <Magnet size={17} />
          </button>
          <button className="icon-btn" aria-pressed={showRulers} title={t('editor.rulers')} aria-label={t('editor.rulers')} onClick={() => setShowRulers((v) => !v)}>
            <Ruler size={17} />
          </button>
          <button className="icon-btn" aria-pressed={plotView} title={t('editor.plotView')} aria-label={t('editor.plotView')} onClick={() => setPlotView((v) => !v)}>
            {plotView ? <Route size={17} /> : <Eye size={17} />}
          </button>
        </div>
        <div className="toolbar-group">
          <button
            className="btn small ghost"
            onClick={async () => {
              const f = await pickFile('.svg,.goodnotes,.json,.txt,.md,.png,.jpg,.jpeg,.gcode,.gco,.nc,.pdf');
              if (f) setImportFile(f);
            }}
          >
            <FileUp size={15} /> {t('common.import')}
          </button>
          <button className="btn small ghost" onClick={() => setSigning(true)} title={t('sig.insert')} data-testid="open-insert-signature">
            <FileSignature size={15} /> <span className="hide-narrow">{t('sig.insert')}</span>
          </button>
          <button className="btn small" onClick={() => void save().then(() => { if(stateRef.current.revision===savedRevision.current) navigate({ name: 'plot', id: doc.id }); })}>
            <Waypoints size={15} /> {t('editor.plotIt')}
          </button>
        </div>
        <span className="save-state" role="status">
          <span data-testid="save-state">{saveLabel}</span>{saveState==='saved'&&app.online===true&&!app.sync.pending?' · '+t('flow.here'):''}
        </span>
      </div>

      <aside className="panel left" aria-label={`${t('editor.pages')} / ${t('editor.layers')}`}>
        <PagesPanel ed={ed} resolver={app.resolver} />
        <LayersPanel ed={ed} />
      </aside>

      <Canvas
        ed={ed as EditorApi}
        tool={tool}
        setTool={setTool}
        resolver={app.resolver}
        showGrid={showGrid}
        gridSize={5}
        snap={snap}
        showRulers={showRulers}
        plot={plot}
        activePenId={activePenId}
        defaultFont={defaultFont}
        onContextMenu={(x, y) => setMenu({ x, y })}
        onEditText={(oid) => setTextFocus((f) => ({ id: oid, n: (f?.n ?? 0) + 1 }))}
        handleRef={canvasRef}
      />

      <aside className="panel right" aria-label={t('editor.inspector')}>
        <Inspector ed={ed} resolver={app.resolver} profiles={app.profiles} textFocus={textFocus} />
      </aside>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {historyOpen && (
        <VersionHistoryDialog<InkDocument>
          collection="documents"
          id={doc.id}
          name={doc.name}
          beforeChange={async () => {
            await saving.current;
            await save();
            if (stateRef.current.revision !== savedRevision.current) throw new Error(t('editor.saveError'));
          }}
          // An ordinary change: saved as usual, and undo brings back what was there.
          onRestore={(d) => ed.change(() => d, { selection: [] })}
          renderVersion={(d, r) => <DocumentVersion key={r.id} doc={d} resolver={app.resolver} pageIndex={state.pageIndex} />}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {importFile && <ImportDialog file={importFile} target={importTarget} onClose={() => setImportFile(null)} />}
      {assign && <AssignStrokesDialog objects={assign} onClose={() => setAssign(null)} />}
      {newSignature && <NewSignatureDialog initial={newSignature} onClose={() => setNewSignature(null)} />}
      {signing && (
        <InsertSignatureDialog
          onClose={() => setSigning(false)}
          onInsert={(sig, width) => {
            // Bottom left of the writing area; the user moves it into place.
            const pg = stateRef.current.doc.pages[stateRef.current.pageIndex]!;
            const y = Math.max(pg.margins.top, Math.min(pg.height * 0.72, pg.height - pg.margins.bottom - (sig.height * width) / Math.max(sig.width, 1e-6)));
            insertObjects([signatureInk(sig, { id: newId('ink'), x: pg.margins.left, y, width })]);
            setSigning(false);
          }}
        />
      )}
    </div>
  );
}

