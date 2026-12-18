// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Optional OctoPrint / Moonraker connection: settings on the printer page, and sending, starting,
 * pausing and stopping plots in Plot Studio. Every file transfer and printer command is a click;
 * starting asks for a checklist first. While Plot Studio shows a connected printer it reads the job
 * status every few seconds (read only).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, PlugZap, RotateCcw, Save, Square, Trash2, Upload } from 'lucide-react';
import { sheetAhead, strokeAt, strokeMarks, type GcodeCheckIssue, type PrinterProfile, type StrokeMark } from '@inkplot/core';
import { api, ApiError, type LinkInfo, type LinkKind, type LinkState, type LinkStatus } from '../api';
import { formatNumber, useLang, useT, type MessageKey, type TFunc } from '../i18n';
import { gcodeCheckMessage } from '../messages';
import { Dialog, errorMessage, Notice, Seg, useConfirm, useToast } from '../ui';

/** A printer connection error in the interface language; other errors as usual. */
export function linkErrorMessage(t: TFunc, e: unknown): string {
  if (e instanceof ApiError && e.code) {
    const key = `link.error.${e.code}`;
    const text = t(key as MessageKey, { detail: '', ...e.params });
    if (text !== key) {
      if (e.code === 'gcode-rejected' && Array.isArray(e.details)) {
        return [text, ...(e.details as GcodeCheckIssue[]).slice(0, 3).map((i) => gcodeCheckMessage(t, i))].join(' ');
      }
      return text.trim();
    }
  }
  return errorMessage(e);
}

/* ---------------- Printer page: the connection ---------------- */

export function LinkSettings({ printerId }: { printerId: string }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [kind, setKind] = useState<LinkKind>('octoprint');
  const [url, setUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const apply = useCallback(
    (i: LinkInfo) => {
      setInfo(i);
      setLoadError(null);
      const l = i.links[printerId];
      setKind(l?.kind ?? 'octoprint');
      setUrl(l?.url ?? '');
      setApiKey('');
    },
    [printerId],
  );
  useEffect(() => {
    let stop = false;
    api.links
      .list()
      .then((i) => !stop && apply(i))
      .catch((e: unknown) => !stop && setLoadError(e));
    return () => {
      stop = true;
    };
  }, [apply]);
  const load = async () => apply(await api.links.list());

  const saved = info?.links[printerId];
  const dirty = !saved || saved.kind !== kind || saved.url !== url.trim() || apiKey !== '';
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setResult(null);
    try {
      await fn();
    } catch (e) {
      setResult({ kind: 'err', text: linkErrorMessage(t, e) });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    act(async () => {
      await api.links.put(printerId, { kind, url: url.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) });
      toast(t('link.saved'));
      await load();
    });
  const test = () =>
    act(async () => {
      const r = await api.links.test(printerId);
      setResult(r.ready ? { kind: 'ok', text: t('link.testOk', { software: r.software }) } : { kind: 'warn', text: t('link.testNotReady', { software: r.software, detail: r.detail ?? '' }) });
    });
  const removeKey = () =>
    act(async () => {
      if (!saved) return;
      await api.links.put(printerId, { kind: saved.kind, url: saved.url, apiKey: null });
      await load();
    });
  const remove = async () => {
    if (!saved || !(await confirm(t('link.removeConfirm', { url: saved.url }), { danger: true, title: t('link.remove'), confirmLabel: t('link.remove') }))) return;
    await act(async () => {
      await api.links.remove(printerId);
      await load();
    });
  };

  return (
    <div className="card section" data-testid="printer-link">
      <h2>{t('link.title')}</h2>
      <p className="muted" style={{ fontSize: 13, margin: 0 }}>
        {t('link.intro')}
      </p>
      {loadError !== null && <Notice kind="err">{errorMessage(loadError)}</Notice>}
      {info && !info.enabled && <Notice>{t('link.off')}</Notice>}
      {info?.enabled && (
        <>
          <Seg
            label={t('link.kind')}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'octoprint', label: 'OctoPrint' },
              { value: 'moonraker', label: t('link.moonraker') },
            ]}
          />
          <div className="cols2">
            <label className="field">
              <span>{t('link.url')}</span>
              <input className="input" type="url" inputMode="url" spellCheck={false} value={url} placeholder={`http://${info.hosts[0] ?? 'octopi.local'}/`} onChange={(e) => setUrl(e.currentTarget.value)} data-testid="link-url" />
              <small className="faint">{t('link.allowed', { hosts: info.hosts.join(', ') })}</small>
            </label>
            <label className="field">
              <span>{t('link.apiKey')}</span>
              <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={apiKey} placeholder={saved?.hasKey ? t('link.apiKeySaved') : t('link.apiKeyOptional')} onChange={(e) => setApiKey(e.currentTarget.value)} data-testid="link-key" />
              <small className="faint">{t('link.apiKeyHint')}</small>
            </label>
          </div>
          <div className="btn-row">
            <button className="btn primary" disabled={busy || !url.trim() || !dirty} onClick={save} data-testid="link-save">
              <Save size={15} /> {t('common.save')}
            </button>
            <button className="btn" disabled={busy || !saved || dirty} onClick={test} title={dirty && saved ? t('link.saveFirst') : undefined} data-testid="link-test">
              <PlugZap size={15} /> {t('link.test')}
            </button>
            {saved?.hasKey && (
              <button className="btn" disabled={busy} onClick={removeKey}>
                {t('link.removeKey')}
              </button>
            )}
            {saved && (
              <button className="btn" disabled={busy} onClick={remove}>
                <Trash2 size={15} /> {t('link.remove')}
              </button>
            )}
          </div>
          {result && <Notice kind={result.kind}>{result.text}</Notice>}
        </>
      )}
    </div>
  );
}

/* ---------------- Plot Studio: sending and watching ---------------- */

export interface PreparedFile {
  file: string;
  text: string;
  sheets: number;
  /** The document page of each sheet. */
  pages: number[];
  /** The paper type it was made for (absent: the paper the printer was calibrated on). */
  paper?: string;
}

interface Sent {
  /** The name on the printer. */
  file: string;
  drawing: boolean;
  bytes: number;
  sheets: number;
  pages: number[];
  marks: StrokeMark[];
  paper?: string;
}

const STATE_BADGE: Record<LinkState, 'ok' | 'warn' | 'err' | 'info' | ''> = {
  idle: 'ok',
  printing: 'info',
  paused: 'warn',
  busy: 'info',
  done: 'ok',
  cancelled: '',
  error: 'err',
  offline: 'err',
};
const RUNNING = new Set<LinkState>(['printing', 'paused', 'busy']);
const CHECKS: MessageKey[] = ['link.checkPaper', 'link.checkPen', 'link.checkClear', 'link.checkPresent'];

export function PrinterSend({
  printer,
  prepare,
  canPlot,
  canDryRun,
  describeError,
  onContinue,
}: {
  printer: PrinterProfile;
  /** The G-code for what is selected, built like the exports (throws like them). */
  prepare: (dry: boolean) => PreparedFile;
  canPlot: boolean;
  canDryRun: boolean;
  describeError: (e: unknown) => string;
  /** Prepare continuing an interrupted plot: a page and its 0-based first stroke. */
  onContinue: (pageIndex: number, startAt: number) => void;
}) {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const confirm = useConfirm();
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [statusError, setStatusError] = useState<unknown>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  /** The job started from here: its stroke positions give "near stroke n". */
  const [active, setActive] = useState<Sent | null>(null);
  const activeRef = useRef<Sent | null>(null);
  /** The last stroke the printer was seen reading; kept when the printer forgets its position. */
  const [lastMark, setLastMark] = useState<StrokeMark | null>(null);
  /** Stopped from here: offer continuing even when the printer just reports "ready" again. */
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [checks, setChecks] = useState<boolean[]>(CHECKS.map(() => false));
  const [poll, setPoll] = useState(0);
  const running = useRef(false);

  useEffect(() => {
    let stop = false;
    api.links
      .list()
      .then((i) => !stop && setInfo(i))
      .catch(() => !stop && setInfo(null));
    return () => {
      stop = true;
    };
  }, [printer.id]);
  const link = info?.enabled ? info.links[printer.id] : undefined;

  useEffect(() => {
    if (!link) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const s = await api.links.status(printer.id);
          if (stop) return;
          running.current = RUNNING.has(s.state);
          setStatus(s);
          setStatusError(null);
          const job = activeRef.current;
          const seen = job && s.file === job.file && s.filePosition !== undefined ? strokeAt(job.marks, s.filePosition) : null;
          if (seen) setLastMark(seen);
        } catch (e) {
          if (stop) return;
          running.current = false;
          setStatusError(e);
        }
      }
      if (!stop) timer = setTimeout(tick, running.current ? 3000 : 10000);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [link, printer.id, poll]);
  const refresh = () => setPoll((n) => n + 1);

  if (!info) return null;

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast(linkErrorMessage(t, e), 'err');
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const upload = (dry: boolean) => {
    let f: PreparedFile;
    try {
      f = prepare(dry);
    } catch (e) {
      toast(describeError(e), 'err');
      return;
    }
    void run(dry ? 'dry' : 'plot', async () => {
      const r = await api.links.upload(printer.id, f.file, f.text);
      setSent({ file: r.file, drawing: r.drawing, bytes: r.bytes, sheets: f.sheets, pages: f.pages, marks: strokeMarks(f.text), ...(f.paper ? { paper: f.paper } : {}) });
      toast(t('link.uploadedToast', { file: r.file }));
    });
  };

  const openStart = () => {
    setChecks(CHECKS.map(() => false));
    setStartOpen(true);
  };
  const start = () => {
    const job = sent;
    setStartOpen(false);
    if (!job) return;
    void run('start', async () => {
      await api.links.start(printer.id, job.file);
      activeRef.current = job;
      setActive(job);
      setLastMark(null);
      setStopped(false);
      setSent(null);
      toast(t('link.started', { printer: printer.name }));
    });
  };
  const control = async (action: 'pause' | 'resume' | 'cancel', sheet: number | null = null) => {
    const resumeText = sheet !== null ? t('link.resumeSheetConfirm', { sheet }) : t('link.resumeConfirm');
    if (action === 'resume' && !(await confirm(resumeText, { title: t('link.resume'), confirmLabel: t('link.resume') }))) return;
    if (action === 'cancel' && !(await confirm(t('link.cancelConfirm'), { danger: true, title: t('link.cancel'), confirmLabel: t('link.cancel') }))) return;
    void run(action, async () => {
      await api.links.control(printer.id, action);
      if (action === 'cancel') setStopped(true);
    });
  };

  const state = status?.state;
  const isRunning = !!state && RUNNING.has(state);
  const position = active && status?.file === active.file ? status.filePosition : undefined;
  const mark = active && position !== undefined ? strokeAt(active.marks, position) : null;
  /** Paused where the file waits for a new sheet. */
  const nextSheet = state === 'paused' && active && position !== undefined ? sheetAhead(active.marks, position) : null;
  const interrupted = (state === 'paused' && nextSheet === null) || state === 'cancelled' || state === 'error' || stopped;
  const resumeMark = interrupted ? (mark ?? lastMark) : null;
  const resumePage = resumeMark && active ? active.pages[resumeMark.sheet - 1] : undefined;

  return (
    <div className="card section" data-testid="printer-send">
      <h3>{t('link.send')}</h3>
      {!info.enabled && <p className="faint" style={{ fontSize: 12, margin: 0 }}>{t('link.offShort')}</p>}
      {info.enabled && !link && (
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          {t('link.none')}{' '}
          <a href={`#/printers/${encodeURIComponent(printer.id)}`}>{t('link.setUp')}</a>
        </p>
      )}
      {link && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {state && <span className={`badge ${STATE_BADGE[state]}`} data-testid="link-state">{t(`link.state.${state}` as MessageKey)}</span>}
            {status?.file && <span className="mono faint" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{status.file}</span>}
          </div>
          {statusError !== null && <Notice kind="err">{linkErrorMessage(t, statusError)}</Notice>}
          {status?.message && state !== 'idle' && state !== 'printing' && <p className="faint" style={{ fontSize: 12, margin: 0 }}>{status.message}</p>}
          {isRunning && status?.progress !== undefined && (
            <div className="field">
              <progress className="progress" value={status.progress} max={1} aria-label={t('link.progressLabel')} />
              <small className="muted">{t('link.progress', { percent: formatNumber(lang, status.progress * 100, 0) })}</small>
            </div>
          )}
          {mark && isRunning && nextSheet === null && (
            <p className="muted" style={{ fontSize: 13, margin: 0 }} data-testid="link-stroke">
              {active!.sheets > 1 ? t('link.nearSheet', { sheet: mark.sheet, n: mark.stroke, total: mark.total }) : t('link.near', { n: mark.stroke, total: mark.total })}
            </p>
          )}
          {nextSheet !== null && (
            <Notice kind="warn">
              <span data-testid="link-next-sheet">{t('link.insertSheet', { sheet: nextSheet })}</span>
            </Notice>
          )}
          <div className="btn-row">
            {state === 'printing' && (
              <button className="btn" disabled={!!busy} onClick={() => control('pause')} data-testid="link-pause">
                <Pause size={15} /> {t('link.pause')}
              </button>
            )}
            {state === 'paused' && (
              <button className="btn" disabled={!!busy} onClick={() => control('resume', nextSheet)} data-testid="link-resume">
                <Play size={15} /> {t('link.resume')}
              </button>
            )}
            {isRunning && (
              <button className="btn" disabled={!!busy} onClick={() => control('cancel')} data-testid="link-cancel">
                <Square size={15} /> {t('link.cancel')}
              </button>
            )}
            {resumeMark && resumePage !== undefined && (
              <button className="btn" onClick={() => onContinue(resumePage, resumeMark.stroke - 1)} data-testid="link-continue">
                <RotateCcw size={15} /> {t('link.continueFrom', { n: resumeMark.stroke })}
              </button>
            )}
          </div>
          {resumeMark && resumePage !== undefined && <p className="faint" style={{ fontSize: 12, margin: 0 }}>{t('link.continueHint')}</p>}

          <div className="btn-row">
            <button className="btn" disabled={!!busy || !canDryRun || isRunning} onClick={() => upload(true)} data-testid="link-upload-dry">
              <Upload size={15} /> {t('link.sendDryRun')}
            </button>
            <button className="btn" disabled={!!busy || !canPlot || isRunning} onClick={() => upload(false)} data-testid="link-upload">
              <Upload size={15} /> {t('link.sendPlot')}
            </button>
          </div>
          {sent && (
            <div className="section" style={{ gap: 8 }}>
              <Notice kind="ok">
                {t('link.uploaded', { file: sent.file })} · {t(sent.drawing ? 'link.draws' : 'link.dryRun')}
                {sent.paper && <> · {t('link.paper', { paper: sent.paper })}</>}
              </Notice>
              <div className="btn-row">
                <button className="btn primary" disabled={!!busy || isRunning || state === 'offline' || state === 'error'} onClick={openStart} data-testid="link-start">
                  <Play size={15} /> {t('link.start')}
                </button>
              </div>
            </div>
          )}
          <p className="faint" style={{ fontSize: 12, margin: 0 }}>{t('link.sendHint')}</p>
        </>
      )}

      {startOpen && sent && (
        <Dialog
          title={t('link.startTitle', { printer: printer.name })}
          onClose={() => setStartOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setStartOpen(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn primary" disabled={!checks.every(Boolean)} onClick={start} data-testid="link-start-confirm">
                <Play size={15} /> {t('link.startNow')}
              </button>
            </>
          }
        >
          <p>
            <span className="mono">{sent.file}</span> · {t(sent.drawing ? 'link.draws' : 'link.dryRun')}
            {sent.paper && <> · {t('link.paper', { paper: sent.paper })}</>}
          </p>
          <div className="section" style={{ gap: 8 }}>
            {CHECKS.map((key, i) => (
              <label className="check" key={key} style={{ alignItems: 'flex-start' }}>
                <input type="checkbox" checked={checks[i]} onChange={(e) => {
                  const v = e.currentTarget.checked;
                  setChecks((c) => c.map((x, k) => (k === i ? v : x)));
                }} />
                <span>{t(key)}</span>
              </label>
            ))}
          </div>
          {sent.sheets > 1 && <Notice>{t('link.sheetsNote', { n: sent.sheets })}</Notice>}
        </Dialog>
      )}
    </div>
  );
}
