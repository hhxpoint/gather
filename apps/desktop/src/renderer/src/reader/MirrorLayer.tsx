import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { MirrorBlock } from '@gather/paper-core';
import type { RectFraction } from '../../../shared/ipc';
import { estimateMirrorFontSize, fitMirrorFontSize } from '../lib/mirror-fit';

export interface MirrorPageInfo {
  blocks: MirrorBlock[];
  pageWidth: number;
  pageHeight: number;
  texts: Map<string, string>;
  pending: Set<string>;
  failed: number;
  total: number;
  /** True when the parsed page has no text lines at all (scanned PDF). */
  scanned: boolean;
  /** Last engine error seen on this page; shown in the toolbar tooltip. */
  lastError?: string;
}

/** Grow the block rect slightly so the cover hides anti-aliased glyph edges. */
function coverFraction(rect: { x: number; y: number; width: number; height: number }, pageWidth: number, pageHeight: number): RectFraction {
  const pad = 1.5;
  const x0 = Math.max(0, (rect.x - pad) / pageWidth);
  const y0 = Math.max(0, 1 - (rect.y + rect.height + pad) / pageHeight);
  const x1 = Math.min(1, (rect.x + rect.width + pad) / pageWidth);
  const y1 = Math.min(1, 1 - (rect.y - pad) / pageHeight);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

interface MirrorLayerProps {
  info: MirrorPageInfo;
  cssWidth: number;
  cssHeight: number;
  zoom: number;
}

export function MirrorLayer(props: MirrorLayerProps): ReactNode {
  const { info } = props;
  if (info.blocks.length === 0) {
    return info.scanned ? <div className="mirror-note">未检测到文本层（可能是扫描版 PDF），对照翻译不可用。</div> : null;
  }
  /* Effective display scale (the pane may clamp the page narrower than pageWidth * zoom). */
  const scale = info.pageWidth > 0 ? props.cssWidth / info.pageWidth : props.zoom;
  return (
    <div className="mirror-layer">
      {info.blocks.map(b => {
        const text = info.texts.get(b.key);
        if (!text) return null;
        const frac = coverFraction(b.rect, info.pageWidth, info.pageHeight);
        return (
          <MirrorBlockView
            key={b.key}
            text={text}
            frac={frac}
            fontPt={b.fontSize}
            lineCount={b.lineCount}
            boxWidthPx={frac.w * props.cssWidth}
            boxHeightPx={frac.h * props.cssHeight}
            zoom={scale}
            justify={text.length >= 60}
          />
        );
      })}
    </div>
  );
}

interface MirrorBlockViewProps {
  text: string;
  frac: RectFraction;
  fontPt: number;
  lineCount: number;
  boxWidthPx: number;
  boxHeightPx: number;
  zoom: number;
  justify: boolean;
}

const BLOCK_PADDING_Y = 3;

function MirrorBlockView(props: MirrorBlockViewProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const lineHeight = props.lineCount <= 1 ? 1.15 : 1.3;
  const maxSize = Math.min(Math.max(Math.max(6, props.fontPt * props.zoom) * 1.04, 9), 42);
  const minSize = 6;
  const [px, setPx] = useState(() => estimateMirrorFontSize(props.text, props.boxWidthPx, props.boxHeightPx, props.fontPt, props.zoom, lineHeight));

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fits = (size: number): boolean => {
      el.style.fontSize = `${size}px`;
      return el.scrollHeight <= el.clientHeight + 1;
    };
    const start = estimateMirrorFontSize(props.text, props.boxWidthPx, props.boxHeightPx, props.fontPt, props.zoom, lineHeight);
    const final = fitMirrorFontSize(start, maxSize, minSize, fits);
    el.style.fontSize = `${final}px`;
    setPx(prev => (Math.abs(prev - final) < 0.01 ? prev : final));
  }, [props.text, props.boxWidthPx, props.boxHeightPx, props.fontPt, props.zoom, lineHeight, maxSize]);

  return (
    <div
      ref={ref}
      className={`mirror-block${props.justify ? ' justify' : ''}`}
      title={props.text}
      style={{
        left: `${props.frac.x * 100}%`,
        top: `${props.frac.y * 100}%`,
        width: `${props.frac.w * 100}%`,
        height: `${props.frac.h * 100}%`,
        fontSize: px,
        lineHeight,
        paddingTop: BLOCK_PADDING_Y / 2,
        paddingBottom: BLOCK_PADDING_Y / 2,
      }}
    >
      {props.text}
    </div>
  );
}
