import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  forwardRef,
} from 'react';
import { getDocument, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist';
import { parsePaper, type ParsedPaper } from '@gather/paper-core';
import type { PaperAnnotation, PaperDocumentInfo } from '../../shared/paper';
import { ensurePdfWorker, releasePdfWorker } from './pdf-worker';
import { flattenOutline, normalizeMeta } from './paper-meta';
import { selectionToPageRects, ANNOTATION_COLORS } from './paper-annotations';
import { errorMessage } from '../../shared/errors';

const OVERSCAN = 1;
const STATE_SAVE_DELAY = 700;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const DEFAULT_ZOOM = 1.25;

export interface PaperViewHandle {
  goToPage(page: number): void;
  setZoomLevel(zoom: number): void;
  getProgress(): { page: number; pages: number; zoom: number };
  focusSearchBox(): void;
}

export interface PaperViewProps {
  bytes: Uint8Array;
  digest: string;
  annotations: PaperAnnotation[];
  onAnnotationsChange: (next: PaperAnnotation[]) => void;
  onDocumentInfo: (info: PaperDocumentInfo) => void;
  onParsed?: (parsed: ParsedPaper) => void;
  onError: (message: string) => void;
  onProgress?: (page: number, pages: number) => void;
  onZoomChange?: (zoom: number) => void;
  activeColor: PaperAnnotation['color'];
}

interface PageEntry {
  el: HTMLDivElement;
  renderTask: { cancel: () => void; promise: Promise<unknown> } | null;
  textLayer: TextLayer | null;
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, +value.toFixed(3)));
}

const PaperView = forwardRef<PaperViewHandle, PaperViewProps>(function PaperView({
  bytes,
  digest,
  annotations,
  onAnnotationsChange,
  onDocumentInfo,
  onParsed,
  onError,
  onProgress,
  onZoomChange,
  activeColor,
}, ref) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoomState] = useState(DEFAULT_ZOOM);
  const [visible, setVisible] = useState<Set<number>>(new Set([1]));
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [pageHeights, setPageHeights] = useState<Map<number, number>>(new Map());
  const pagesRef = useRef(new Map<number, PageEntry>());
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const saveTimerRef = useRef(0);

  const setZoom = useCallback((value: number) => {
    setZoomState(clampZoom(value));
  }, []);

  useEffect(() => {
    onZoomChange?.(zoom);
  }, [zoom]);

  // ---- document lifecycle -------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    ensurePdfWorker();
    const task = getDocument({
      data: bytes,
      password: password || undefined,
    });
    task.promise.then(async loaded => {
      if (cancelled) {
        void task.destroy();
        return;
      }
      docRef.current = loaded;
      setDoc(loaded);
      setNumPages(loaded.numPages);
      setPasswordNeeded(false);
      setLoading(false);
      // Resolve outline destinations to page indices.
      const outlineRaw = await loaded.getOutline().catch(() => null);
      const flat = flattenOutline(outlineRaw);
      const outline: PaperDocumentInfo['outline'] = [];
      for (const item of flat) {
        let page = 0;
        if (item.dest) {
          try {
            const dest = typeof item.dest === 'string'
              ? await loaded.getDestination(item.dest)
              : item.dest;
            if (Array.isArray(dest) && dest[0]) {
              const pageIndex = typeof dest[0] === 'object'
                ? dest[0].num ?? (await loaded.getPageIndex(dest[0]))
                : dest[0];
              page = Number(pageIndex);
            }
          } catch {
            page = 0;
          }
        }
        outline.push({ title: item.title, page: Number.isFinite(page) ? page : 0, level: item.level });
      }
      const rawMeta = await loaded.getMetadata().catch(() => null);
      onDocumentInfo({
        fingerprint: { digest, size: bytes.byteLength },
        numPages: loaded.numPages,
        meta: normalizeMeta(rawMeta as never),
        outline,
        decrypted: Boolean(password),
      });
      // Structural parsing runs after first paint: extract text content page by
      // page with idle yielding so a 50-page paper never blocks the UI.
      void (async () => {
        try {
          const pages = [];
          for (let pageNumber = 1; pageNumber <= loaded.numPages; pageNumber += 1) {
            if (cancelled) return;
            const page = await loaded.getPage(pageNumber);
            const viewport = page.getViewport({ scale: 1 });
            const content = await page.getTextContent();
            pages.push({
              index: pageNumber - 1,
              width: viewport.width,
              height: viewport.height,
              items: content.items as never[],
            });
            if (pageNumber % 4 === 0) {
              await new Promise<void>(resolve => {
                if (typeof window.requestIdleCallback === 'function') {
                  window.requestIdleCallback(() => resolve());
                } else {
                  setTimeout(resolve, 16);
                }
              });
            }
          }
          if (cancelled) return;
          const parsed = parsePaper(pages);
          onParsed?.(parsed);
        } catch (error) {
          console.error('Gather paper structure parsing failed:', error);
        }
      })();
    }).catch((error: unknown) => {
      if (cancelled) return;
      const name = (error as { name?: string })?.name;
      if (name === 'PasswordException') {
        setPasswordNeeded(true);
        setLoading(false);
        return;
      }
      setLoading(false);
      onError(errorMessage(error, '无法打开这份 PDF。'));
    });
    return () => {
      cancelled = true;
      docRef.current = null;
      void task.destroy().catch(() => undefined);
      pagesRef.current.clear();
      releasePdfWorker();
    };
    // Reload only when bytes or password change; other props are read via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, password]);

  // ---- page size measurement ---------------------------------------------
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    (async () => {
      const heights = new Map<number, number>();
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        const page = await doc.getPage(pageNumber);
        const viewport = page.getViewport({ scale: zoomRef.current });
        heights.set(pageNumber, viewport.height);
        if (pageNumber % 10 === 0) {
          // Yield so the UI stays responsive on large documents.
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (!cancelled) setPageHeights(heights);
    })();
    return () => { cancelled = true; };
  }, [doc]);

  // ---- visibility tracking -------------------------------------------------
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const pages = new Set<number>();
      const top = container.scrollTop;
      const bottom = top + container.clientHeight;
      for (const child of Array.from(container.children) as HTMLElement[]) {
        const pageNumber = Number(child.dataset.page);
        if (!pageNumber) continue;
        const childTop = child.offsetTop;
        const childBottom = childTop + child.offsetHeight;
        if (childBottom >= top && childTop <= bottom) pages.add(pageNumber);
      }
      setVisible(pages);
    };
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };
    update();
    const observer = new ResizeObserver(onScroll);
    observer.observe(container);
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      container.removeEventListener('scroll', onScroll);
    };
  }, [numPages]);

  // ---- render pages near the viewport --------------------------------------
  useEffect(() => {
    if (!doc) return;
    const targets = new Set<number>();
    const sortedVisible = Array.from(visible).sort((a, b) => a - b);
    const anchor = sortedVisible.length ? sortedVisible : [1];
    for (const page of anchor) {
      for (let offset = -OVERSCAN; offset <= OVERSCAN; offset += 1) {
        const candidate = page + offset;
        if (candidate >= 1 && candidate <= numPages) targets.add(candidate);
      }
    }
    for (const target of targets) {
      void renderPage(target);
    }
    // Release pages far outside the viewport to bound memory.
    for (const [pageNumber, entry] of Array.from(pagesRef.current.entries())) {
      if (!targets.has(pageNumber) && Math.abs(pageNumber - anchor[0]) > OVERSCAN + 2) {
        entry.renderTask?.cancel();
        entry.textLayer?.cancel();
        entry.el.querySelector('canvas')?.remove();
        pagesRef.current.delete(pageNumber);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, doc, zoom, numPages]);

  const renderPage = useCallback(async (pageNumber: number) => {
    const loadedDoc = docRef.current;
    if (!loadedDoc || pageNumber < 1 || pageNumber > loadedDoc.numPages) return;
    const container = scrollRef.current?.querySelector<HTMLDivElement>(`[data-page="${pageNumber}"]`);
    if (!container) return;
    const existing = pagesRef.current.get(pageNumber);
    const entry: PageEntry = existing ?? { el: container, renderTask: null, textLayer: null };
    if (!existing) pagesRef.current.set(pageNumber, entry);
    entry.renderTask?.cancel();
    entry.textLayer?.cancel();
    try {
      const page = await loadedDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: zoomRef.current });
      let canvas = container.querySelector('canvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        container.prepend(canvas);
      }
      const outputScale = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) return;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
      const renderTask = page.render({ canvas, canvasContext: context, viewport, transform });
      entry.renderTask = renderTask as never;
      await (renderTask as { promise: Promise<unknown> }).promise;
      if (pagesRef.current.get(pageNumber) !== entry) return;
      // Text layer for selection + search.
      const textHost = container.querySelector<HTMLElement>('.paper-text');
      if (textHost) {
        textHost.innerHTML = '';
        textHost.style.setProperty('--scale-factor', String(viewport.scale));
        const textLayer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: textHost,
          viewport,
        });
        entry.textLayer = textLayer;
        await textLayer.render();
      }
    } catch (error) {
      const name = (error as { name?: string })?.name;
      if (name !== 'RenderingCancelledException' && name !== 'AbortException') {
        console.error('Gather paper page render failed:', error);
      }
    }
  }, []);

  // ---- reading position persistence ----------------------------------------
  const persistState = useCallback(() => {
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const first = Array.from(visibleRef.current).sort((a, b) => a - b)[0] ?? 1;
      void window.gather?.writeReadingState(digest, {
        page: Math.max(0, first - 1),
        offset: 0,
        zoom: zoomRef.current,
      }).catch(() => undefined);
    }, STATE_SAVE_DELAY);
  }, [digest]);

  useEffect(() => {
    if (visible.size === 0) return;
    const first = Array.from(visible).sort((a, b) => a - b)[0] ?? 1;
    onProgress?.(first, numPages);
    persistState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, persistState]);

  // Restore reading position after first layout.
  useEffect(() => {
    if (!doc || pageHeights.size === 0) return;
    let cancelled = false;
    void window.gather?.readReadingState(digest).then(saved => {
      if (cancelled || !saved) return;
      if (saved.zoom >= MIN_ZOOM && saved.zoom <= MAX_ZOOM) setZoom(saved.zoom);
      if (saved.page > 0) {
        window.setTimeout(() => goToPage(saved.page + 1), 200);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, pageHeights.size]);

  // ---- imperative handle ----------------------------------------------------
  const goToPage = useCallback((page: number) => {
    const container = scrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-page="${Math.max(1, page)}"]`);
    target?.scrollIntoView({ block: 'start' });
  }, []);

  useImperativeHandle(ref, () => ({
    goToPage,
    setZoomLevel: setZoom,
    getProgress: () => ({
      page: Array.from(visibleRef.current).sort((a, b) => a - b)[0] ?? 1,
      pages: numPages,
      zoom: zoomRef.current,
    }),
    focusSearchBox: () => {
      scrollRef.current?.closest('.paper-shell')?.querySelector<HTMLInputElement>('.paper-search input')?.focus();
    },
  }), [goToPage, setZoom, numPages]);

  // ---- annotation helpers ----------------------------------------------------
  function addAnnotation(pageElement: HTMLElement) {
    const payload = selectionToPageRects(pageElement);
    if (!payload) return;
    const pageNumber = Number(pageElement.dataset.page);
    const now = new Date().toISOString();
    const annotation: PaperAnnotation = {
      id: crypto.randomUUID(),
      page: pageNumber - 1,
      kind: 'highlight',
      color: activeColor,
      rects: payload.rects,
      text: payload.text,
      note: '',
      createdAt: now,
      updatedAt: now,
    };
    onAnnotationsChange([...annotations, annotation]);
  }

  const pageAnnotations = useMemo(() => {
    const map = new Map<number, PaperAnnotation[]>();
    for (const annotation of annotations) {
      const list = map.get(annotation.page) ?? [];
      list.push(annotation);
      map.set(annotation.page, list);
    }
    return map;
  }, [annotations]);

  function removeAnnotation(id: string) {
    onAnnotationsChange(annotations.filter(annotation => annotation.id !== id));
  }

  if (loading && !doc) {
    return (
      <div className="paper-loading">
        <div className="paper-loading-card">
          <strong>正在解析 PDF…</strong>
          <span>大型文档可能需要几秒钟。</span>
        </div>
      </div>
    );
  }

  if (passwordNeeded) {
    return (
      <div className="paper-loading">
        <form
          className="paper-loading-card"
          onSubmit={event => {
            event.preventDefault();
            setPasswordNeeded(false);
            setLoading(true);
            // Re-trigger the loader by mutating the password state.
            setPassword(event.currentTarget.password.value);
          }}
        >
          <strong>这份 PDF 已加密</strong>
          <span>输入打开密码后继续阅读。密码只在本机内存中使用。</span>
          <input
            name="password"
            type="password"
            placeholder="PDF 密码"
            aria-label="PDF 密码"
            autoFocus
          />
          <button type="submit">解锁</button>
        </form>
      </div>
    );
  }

  return (
    <div className="paper-scroll" ref={scrollRef}>
      <div className="paper-pages">
        {Array.from({ length: numPages }, (_, index) => index + 1).map(pageNumber => {
          const height = pageHeights.get(pageNumber);
          const pageMarks = pageAnnotations.get(pageNumber - 1) ?? [];
          return (
            <div
              key={pageNumber}
              className="paper-page"
              data-page={pageNumber}
              style={height ? { height: `${height}px` } : undefined}
              onMouseUp={event => {
                const pageElement = event.currentTarget;
                window.setTimeout(() => addAnnotation(pageElement), 10);
              }}
            >
              <div className="paper-text" />
              {pageMarks.map(annotation => (
                <div key={annotation.id} className="paper-annotation-group">
                  {annotation.rects.map((rect, rectIndex) => (
                    <span
                      key={rectIndex}
                      className="paper-annotation"
                      style={{
                        left: `${rect.x * 100}%`,
                        top: `${rect.y * 100}%`,
                        width: `${rect.w * 100}%`,
                        height: `${rect.h * 100}%`,
                        background: ANNOTATION_COLORS[annotation.color],
                      }}
                      title={`${annotation.text}${annotation.note ? ` — ${annotation.note}` : ''}`}
                    />
                  ))}
                  <button
                    type="button"
                    className="paper-annotation-delete"
                    aria-label="删除标注"
                    onClick={() => removeAnnotation(annotation.id)}
                    style={{
                      left: `${(annotation.rects[0]?.x ?? 0) * 100}%`,
                      top: `${((annotation.rects[0]?.y ?? 0) * 100)}%`,
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
});

export default PaperView;
