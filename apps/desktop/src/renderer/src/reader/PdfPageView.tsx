import type { ReactNode } from 'react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { AnnotationRecord, RectFraction } from '../../../shared/ipc';
import { hexWithAlpha } from '../lib/rects';
import { MirrorLayer, type MirrorPageInfo } from './MirrorLayer';

export interface LinkTarget {
  url: string | null;
  dest: unknown;
}

export interface SchedulerLike {
  enqueue(key: string, priority: number, start: (flag: { cancelled: boolean }, onCancel: (fn: () => void) => void) => Promise<void>): void;
  remove(key: string): void;
}

interface PdfPageViewProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  cssWidth: number;
  cssHeight: number;
  zoom: number;
  active: boolean;
  releaseBitmap: boolean;
  paperTheme: string;
  annotations: AnnotationRecord[];
  searchHits: RectFraction[];
  currentSearchHitIndex: number;
  pulseRects: RectFraction[];
  /** When set, the page renders the bilingual mirror layer instead of the original text layer. */
  mirror?: MirrorPageInfo | null;
  schedulerKey: string;
  priority: number;
  scheduler: SchedulerLike;
  onAnnotationClick(ann: AnnotationRecord, e: React.MouseEvent): void;
  onLinkClick(target: LinkTarget): void;
  areaMode: boolean;
  onAreaRect(pageNumber: number, rect: RectFraction): void;
}

interface LinkRect {
  fraction: RectFraction;
  url: string | null;
  dest: unknown;
}

function fracStyle(r: RectFraction): CSSProperties {
  return {
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.w * 100}%`,
    height: `${r.h * 100}%`,
  };
}

export function PdfPageView(props: PdfPageViewProps): ReactNode {
  const {
    doc, pageNumber, cssWidth, cssHeight, zoom, active, releaseBitmap, paperTheme,
    annotations, searchHits, currentSearchHitIndex, pulseRects, mirror,
    schedulerKey, priority, scheduler,
    onAnnotationClick, onLinkClick, areaMode, onAreaRect,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<LinkRect[]>([]);
  const textLayerInstanceRef = useRef<{ cancel(): void } | null>(null);
  const areaStartRef = useRef<{ x: number; y: number } | null>(null);
  const [areaGhost, setAreaGhost] = useState<RectFraction | null>(null);
  const mirrorActiveRef = useRef(Boolean(mirror));
  mirrorActiveRef.current = Boolean(mirror);

  useEffect(() => {
    if (!active) {
      scheduler.remove(schedulerKey);
      textLayerInstanceRef.current?.cancel();
      textLayerInstanceRef.current = null;
      return;
    }
    let disposed = false;
    scheduler.enqueue(schedulerKey, priority, async (flag, onCancel) => {
      const page = await doc.getPage(pageNumber);
      if (flag.cancelled || disposed) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      /* Render at the size the page-box actually displays (the layout clamps the width to the pane).
         Sizing by `zoom` alone made the canvas overflow the box in narrow panes and misaligned every
         fraction-positioned overlay (text layer, annotations, mirror translations). */
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = cssWidth / (baseViewport.width || cssWidth);
      const viewport = page.getViewport({ scale: scale * dpr });
      const cssViewport = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${Math.floor(cssViewport.width)}px`;
      canvas.style.height = `${Math.floor(cssViewport.height)}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // viewport already scales by dpr; an extra transform would multiply coordinates by dpr twice
      const renderTask = page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      });
      onCancel(() => {
        try {
          renderTask.cancel();
        } catch { /* already finished */ }
      });
      await renderTask.promise;
      if (flag.cancelled || disposed) return;
      setRendered(true);

      const host = textLayerRef.current;
      if (host && !mirrorActiveRef.current) {
        host.replaceChildren();
        host.style.setProperty('--scale-factor', String(scale));
        host.style.setProperty('--total-scale-factor', String(scale));
        const { TextLayer } = await import('pdfjs-dist');
        const tl = new TextLayer({
          textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
          container: host,
          viewport: cssViewport,
        });
        textLayerInstanceRef.current = tl;
        await tl.render();
        if (flag.cancelled || disposed) return;
      }

      try {
        const annots = await page.getAnnotations();
        if (flag.cancelled || disposed) return;
        const base = page.getViewport({ scale: 1 });
        const mapped: LinkRect[] = [];
        for (const a of annots) {
          if (a.subtype !== 'Link') continue;
          const rect = a.rect as number[];
          const p1 = base.convertToViewportPoint(rect[0], rect[1]);
          const p2 = base.convertToViewportPoint(rect[2], rect[3]);
          const x = Math.min(p1[0], p2[0]) / base.width;
          const y = Math.min(p1[1], p2[1]) / base.height;
          const w = Math.abs(p2[0] - p1[0]) / base.width;
          const h = Math.abs(p2[1] - p1[1]) / base.height;
          if (w <= 0 || h <= 0) continue;
          mapped.push({ fraction: { x, y, w, h }, url: typeof a.url === 'string' ? a.url : null, dest: a.dest ?? null });
        }
        setLinks(mapped);
      } catch { /* link layer is optional */ }
    });
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, zoom, schedulerKey, cssWidth]);

  useEffect(() => {
    if (!releaseBitmap || !rendered) return;
    scheduler.remove(schedulerKey);
    textLayerInstanceRef.current?.cancel();
    textLayerInstanceRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    textLayerRef.current?.replaceChildren();
    setRendered(false);
    setLinks([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [releaseBitmap]);

  useEffect(() => () => {
    scheduler.remove(schedulerKey);
    textLayerInstanceRef.current?.cancel();
  }, [scheduler, schedulerKey]);

  const onAreaMouseDown = (e: React.MouseEvent): void => {
    if (!areaMode || e.button !== 0) return;
    const host = e.currentTarget as HTMLElement;
    const rect = host.getBoundingClientRect();
    areaStartRef.current = {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
    setAreaGhost({ x: areaStartRef.current.x, y: areaStartRef.current.y, w: 0, h: 0 });
    e.preventDefault();
    e.stopPropagation();
    const move = (ev: MouseEvent): void => {
      const start = areaStartRef.current;
      if (!start) return;
      const curX = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      const curY = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
      setAreaGhost({
        x: Math.min(start.x, curX),
        y: Math.min(start.y, curY),
        w: Math.abs(curX - start.x),
        h: Math.abs(curY - start.y),
      });
    };
    const up = (ev: MouseEvent): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const start = areaStartRef.current;
      areaStartRef.current = null;
      if (!start) return;
      const curX = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      const curY = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
      const ghost = {
        x: Math.min(start.x, curX),
        y: Math.min(start.y, curY),
        w: Math.abs(curX - start.x),
        h: Math.abs(curY - start.y),
      };
      setAreaGhost(null);
      if (ghost.w > 0.01 && ghost.h > 0.01) onAreaRect(pageNumber, ghost);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div
      className="page-box"
      data-page={pageNumber}
      data-paper-theme={paperTheme}
      style={{ width: cssWidth, height: cssHeight }}
    >
      <canvas ref={canvasRef} style={{ width: cssWidth, height: cssHeight }} />
      {mirror ? (
        <MirrorLayer info={mirror} cssWidth={cssWidth} cssHeight={cssHeight} zoom={zoom} />
      ) : (
        <div className="textLayer" ref={textLayerRef} />
      )}
      <div className="link-layer">
        {links.map((l, i) => (
          <span
            key={i}
            className="link-rect"
            style={fracStyle(l.fraction)}
            title={l.url ?? '跳转'}
            onClick={e => {
              e.stopPropagation();
              onLinkClick({ url: l.url, dest: l.dest });
            }}
          />
        ))}
      </div>
      <div className="search-layer">
        {searchHits.map((r, i) => (
          <span key={i} className={`search-hit${i === currentSearchHitIndex ? ' current' : ''}`} style={fracStyle(r)} />
        ))}
      </div>
      <div className="annot-layer">
        {annotations.map(a =>
          a.rects.map((r, ri) => (
            <div
              key={`${a.id}:${ri}`}
              title={a.note || a.text || undefined}
              className={`annot-rect kind-${a.kind}`}
              style={{
                ...fracStyle(r),
                color: a.color,
                background: a.kind === 'highlight' ? hexWithAlpha(a.color, 0.32) : 'transparent',
              }}
              onClick={e => {
                e.stopPropagation();
                onAnnotationClick(a, e);
              }}
            />
          )),
        )}
        {pulseRects.map((r, i) => (
          <span key={`pulse-${i}`} className="pulse-rect" style={fracStyle(r)} />
        ))}
      </div>
      {areaMode ? (
        <div className="area-capture" onMouseDown={onAreaMouseDown}>
          {areaGhost ? (
            <div style={{ position: 'absolute', ...fracStyle(areaGhost), background: 'var(--accent-soft-strong)', outline: '1.5px dashed var(--accent)' }} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
