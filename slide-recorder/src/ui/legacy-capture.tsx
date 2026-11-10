/*
Legacy captured-tab recorder preserved for future reuse. This entire file is
commented out: the desktop workflow uses useSlidesWindow and a live camera pane.

import { layouts, type Layout } from '../layout';
import { SourceOwner, type SourceSnapshot } from '../sources';
import { Composition } from './Composition';

const empty = (kind: 'camera' | 'slides'): SourceSnapshot => ({ kind, status: 'idle', stream: null, settings: null, message: '' });
function validSlidesUrl(raw: string) {
  try { const url = new URL(raw.trim()); return url.protocol === 'https:' && url.hostname === 'docs.google.com' && /^\/presentation\/d\/[\w-]+(?:\/|$)/.test(url.pathname) ? url.href : null; }
  catch { return null; }
}

export function App() {
  const [camera, setCamera] = useState<SourceSnapshot>(empty('camera'));
  const [slides, setSlides] = useState<SourceSnapshot>(empty('slides'));
  const cameraOwner = useRef<SourceOwner | null>(null), slidesOwner = useRef<SourceOwner | null>(null);
  if (!cameraOwner.current) cameraOwner.current = new SourceOwner('camera', setCamera);
  if (!slidesOwner.current) slidesOwner.current = new SourceOwner('slides', setSlides);
  const [link, setLink] = useState('');
  const [layout, setLayout] = useState<Layout>('50');
  const [recordingView, setRecordingView] = useState(false);
  const [report, setReport] = useState<CapabilityReport | null>(null);
  const [checking, setChecking] = useState(true);
  const generation = useRef(0);
  const inspect = async () => {
    const current = ++generation.current;
    setChecking(true);
    try { const result = await inspectCapabilities(); if (generation.current === current) setReport(result); }
    catch { if (generation.current === current) setReport(null); }
    finally { if (generation.current === current) setChecking(false); }
  };
  useEffect(() => { void inspect(); return () => { generation.current += 1; cameraOwner.current?.stop(); slidesOwner.current?.stop(); }; }, []);
  useEffect(() => {
    const selectLayout = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && recordingView) { setRecordingView(false); return; }
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
      const key = /^Digit[1-4]$/.test(event.code) ? event.code.slice(-1) : event.key;
      const item = layouts[Number(key) - 1];
      if (item) setLayout(item.value);
    };
    window.addEventListener('keydown', selectLayout);
    return () => window.removeEventListener('keydown', selectLayout);
  }, [recordingView]);
  useEffect(() => {
    document.documentElement.classList.toggle('recording-view-active', recordingView);
    return () => document.documentElement.classList.remove('recording-view-active');
  }, [recordingView]);
  const blockers = report ? [report.secureContext, report.camera, report.tabCapture, report.frameBridge, report.offscreenCanvas, report.h264, report.opfs, report.storageEstimate, report.savePicker].filter((item) => !item.available) : [];
  return (
    <main className={`page-shell${recordingView ? ' recording-view' : ''}`}>
      <header className="topbar">
        <a className="brand" href="/" aria-label="Slide Camera Recorder home">
          <span className="brand-mark" aria-hidden="true">SC</span>
          <span>Slide Camera Recorder</span>
        </a>
        <span className="privacy-note"><span className="status-dot" /> Silent · stays on this computer</span>
      </header>

      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">LOCAL RECORDING STUDIO</p>
        <h1 id="page-title">Set up your recording</h1>
        <p className="intro-copy">Open Slides and arrange its window beside this recorder. Chrome asks separately for camera, tab sharing, and the file destination.</p>
      </section>

      <section className="source-grid" aria-label="Recording sources">
        <article className="source-card slides-card">
          <div className="card-heading"><span className="source-icon" aria-hidden="true">▤</span><div><h2>Slides</h2><p>Presentation tab</p></div><span className="badge">{slides.status}</span></div>
          <label className="field-label" htmlFor="slides-link">Google Slides link</label>
          <div className="link-row"><input id="slides-link" type="url" value={link} onChange={(event) => setLink(event.target.value)} placeholder="Paste a Slides link" autoComplete="off" /><button className="button secondary" type="button" disabled={!validSlidesUrl(link)} onClick={() => window.open(validSlidesUrl(link)!, '_blank', 'noopener')}>Open Slides</button></div>
          <button className="button outline full-width" type="button" disabled={!report?.tabCapture.available || slides.status === 'requesting'} onClick={() => void slidesOwner.current?.acquire()}>Choose Slides tab <span aria-hidden="true">↗</span></button>
          {slides.status === 'preview' && <button className="button secondary full-width" type="button" onClick={() => slidesOwner.current?.confirm()}>This is my Slides tab</button>}
          <p className="help-text">Select the actual Slides tab in Chrome’s chooser, then confirm your selection. This site cannot verify its URL or identity.</p>{slides.message && <p role="status" className="source-message">{slides.message}</p>}
        </article>

        <article className="source-card camera-card">
          <div className="card-heading"><span className="source-icon camera-icon" aria-hidden="true">▣</span><div><h2>Camera</h2><p>Signing area input</p></div><span className="badge">{camera.status}</span></div>
          <div className="camera-actions"><span className="help-text">Camera permission is only requested when you enable it.</span><button className="button secondary" type="button" disabled={!report?.camera.available || camera.status === 'requesting'} onClick={() => void cameraOwner.current?.acquire()}>{camera.status === 'ready' ? 'Retry camera' : 'Enable camera'}</button></div>
          {camera.settings && <p className="help-text">Delivered: {camera.settings.width ?? '?'}×{camera.settings.height ?? '?'} at {camera.settings.frameRate ?? '?'} fps</p>}{camera.message && <p role="status" className="source-message">{camera.message}</p>}
        </article>
      </section>

      <section className="composition-card" aria-label="Composed live preview">
        <div className="layout-control">
          <h2 id="layout-label">Recording layout</h2>
          <div className="recording-view-actions">
            <div className="layout-options" role="group" aria-labelledby="layout-label">
              {layouts.map((item, index) => <button key={item.value} className="layout-button" type="button" aria-pressed={layout === item.value} aria-keyshortcuts={`Control+Shift+${index + 1}`} onClick={() => setLayout(item.value)}><kbd aria-hidden="true">Ctrl+Shift+{index + 1}</kbd><span>{item.label}</span></button>)}
            </div>
            <button className="button recording-view-button" type="button" onClick={() => setRecordingView(true)}>Recording view (press Esc to exit)</button>
          </div>
        </div>
        <Composition slides={slides.stream} camera={camera.stream} layout={layout} />
        <p>Focus Slides for its normal arrow and Space navigation. Click this recorder to use its controls.</p>
      </section>
      <section className="recording-bar" aria-label="Recording controls">
        <div className="recording-status"><span className="status-icon" aria-hidden="true">Ⅱ</span><div><strong>{checking ? 'Checking browser support…' : slides.status === 'ready' && (layout === '100' || camera.status === 'ready') ? 'Sources ready; recording pipeline pending' : report?.supported ? 'Choose and confirm sources' : 'Recording unavailable'}</strong><span>{checking ? 'Checking required APIs without requesting permissions.' : blockers[0]?.reason ?? 'Background recording and local export are not yet implemented or verified.'}</span></div></div>
        <button className="button record-button" type="button" disabled><span className="record-dot" aria-hidden="true" />Start recording</button>
      </section>
      <section className="capability-panel" aria-label="Browser capability report" aria-live="polite">
        <div className="capability-heading"><div><h2>Browser support</h2><p>{checking ? 'Inspecting this browser without requesting camera, tab, or file access.' : report?.environment ?? 'Capability inspection could not complete.'}</p></div><button className="button outline" type="button" onClick={() => void inspect()} disabled={checking}>Check again</button></div>
        {report && <><p className="capability-footnote">Release target: desktop Chrome on Windows. Current APIs are checked directly; the browser name alone does not establish support.</p><p className={report.supported ? 'capability-result good' : 'capability-result'}>{report.supported ? 'Required browser APIs are available.' : `${blockers.length} required ${blockers.length === 1 ? 'capability is' : 'capabilities are'} unavailable. Start recording stays disabled.`}</p><ul>{[
          ['Secure context', report.secureContext], ['Camera API', report.camera], ['Tab capture API', report.tabCapture], ['Frame processing', report.frameBridge], ['Worker OffscreenCanvas', report.offscreenCanvas], ['H.264 1080p/30', report.h264], ['OPFS', report.opfs], ['Storage estimate', report.storageEstimate], ['Save picker', report.savePicker],
        ].map(([name, item]) => <li key={name as string}><strong>{name as string}:</strong> {(item as {available:boolean;reason:string}).available ? 'Available' : (item as {available:boolean;reason:string}).reason}</li>)}</ul><p className="capability-footnote">{report.workerPath ? `Frame path: ${report.workerPath}. ` : ''}{report.codec ? `Encoder probe: ${report.codec.codec}. ` : ''}{report.notes.join(' ')}</p></>}
      </section>
      <footer><span>Recording is silent and saved locally after you approve a destination.</span><span>Requires a secure connection (HTTPS or localhost)</span></footer>
    </main>
  );
}
import { useEffect, useRef, useState } from 'react';
import { inspectCapabilities } from '../capabilities';
import type { CapabilityReport } from '../capabilities';
*/
