import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useId,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
} from 'react';
import {
  buildCandles,
  hasWick,
  priceScale,
  type Candle,
  type CandleMetric,
  type Period,
} from '../gainz-candles';
import { buildVolumePeriods, type VolumePeriod } from '../gainz-volume';
import { useTheme } from '../theme';
import { ChartPointButton } from './ChartDetails';
import {
  buildBodyweightDetail,
  buildCandleDetail,
  buildMonthlyDayDetail,
  buildMonthlyDaySeries,
  buildVolumeDetail,
  clampViewport,
  clientToLocal,
  formatBodyweightAxisLabel,
  formatBodyweightPointLabel,
  formatMonthlyDayAxisLabel,
  formatMonthlyDayPointLabel,
  formatPeriodAxisLabel,
  formatPeriodPointLabel,
  getMinSpan,
  indexFromLocalX,
  initialViewport,
  panViewport,
  parsePeriodKeyYear,
  rangeScale,
  selectTimelineTicks,
  visibleIndexRange,
  zeroBasedScale,
  zoomViewportAt,
  type ChartDetailData,
  type ExpandedGraphRequest,
  type MonthlyDayDatum,
  type TimelineTickLabel,
  type Viewport,
} from '../expanded-graph-math';
import { useLandscapeLock } from '../useLandscapeLock';
import './ExpandedGraphView.css';

interface ExpandedGraphViewProps {
  request: ExpandedGraphRequest;
  lockSessionId: number;
  onClose: () => void;
}

const PERIODS: { key: Period; label: string }[] = [
  { key: 'Day', label: '1D' },
  { key: 'Week', label: '1W' },
  { key: 'Month', label: '1M' },
  { key: 'Year', label: '1Y' },
];

const METRICS: { key: CandleMetric; label: string }[] = [
  { key: 'weight', label: 'Weight' },
  { key: 'reps', label: 'Reps' },
];

const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const AXIS_LEFT = 54;
const PAD_RIGHT = 14;
const PAD_TOP = 12;
const X_AXIS_H = 34;
const SCROLLBAR_H = 8;
const TAP_TOLERANCE_PX = 6;

function formatCompactNumber(v: number, decimals = 0): string {
  if (Math.abs(v) >= 10000) {
    return `${(v / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return decimals > 0 ? v.toFixed(decimals) : String(Math.round(v));
}

function localDayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export default function ExpandedGraphView({
  request,
  lockSessionId,
  onClose,
}: ExpandedGraphViewProps) {
  const { theme } = useTheme();
  const clipId = useId();
  const areaGradId = useId();
  const { viewportWidth, viewportHeight, isCssRotated } = useLandscapeLock(lockSessionId);

  const [period, setPeriod] = useState<Period>(() =>
    request.kind === 'strength' || request.kind === 'volume' ? request.initialPeriod : 'Week',
  );
  const [metric, setMetric] = useState<CandleMetric>(() =>
    request.kind === 'strength' ? request.initialMetric : 'weight',
  );
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Sync period/metric if a new request arrives while mounted
  useEffect(() => {
    if (request.kind === 'strength') {
      setPeriod(request.initialPeriod);
      setMetric(request.initialMetric);
    } else if (request.kind === 'volume') {
      setPeriod(request.initialPeriod);
    }
    setSelectedIndex(null);
  }, [request]);

  // Derived data per graph kind
  const candles = useMemo<Candle[]>(
    () => (request.kind === 'strength' ? buildCandles(request.sessions, period, metric) : []),
    [request, period, metric],
  );

  const volumePeriods = useMemo<VolumePeriod[]>(
    () => (request.kind === 'volume' ? buildVolumePeriods(request.rows, period) : []),
    [request, period],
  );

  const bodyweightSorted = useMemo(
    () =>
      request.kind === 'bodyweight'
        ? [...request.entries].sort((a, b) => a.at - b.at || (a.id ?? 0) - (b.id ?? 0))
        : [],
    [request],
  );

  const monthlyDays = useMemo<MonthlyDayDatum[]>(
    () =>
      request.kind === 'monthly-workouts'
        ? buildMonthlyDaySeries(request.todayKey, request.workouts)
        : [],
    [request],
  );

  const count =
    request.kind === 'strength'
      ? candles.length
      : request.kind === 'volume'
        ? volumePeriods.length
        : request.kind === 'bodyweight'
          ? bodyweightSorted.length
          : monthlyDays.length;

  const [viewport, setViewport] = useState<Viewport>(() => initialViewport(count));
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  useEffect(() => {
    setViewport(initialViewport(count));
    setSelectedIndex(null);
  }, [count, request, period, metric]);

  // Measure interactive plot stage dimensions (pre-transform local px)
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(() => ({
    width: Math.max(viewportWidth, viewportHeight),
    height: Math.max(200, Math.min(viewportWidth, viewportHeight) - 46),
  }));

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setStageSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const w = entry.contentRect.width || el.clientWidth;
      const h = entry.contentRect.height || el.clientHeight;
      if (w > 0 && h > 0) {
        setStageSize({ width: w, height: h });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [selectedIndex !== null, isCssRotated, viewportWidth, viewportHeight]);

  // Inline concrete theme tokens for SVG presentation attributes
  const colors = useMemo(() => {
    if (typeof document === 'undefined') {
      return {
        accent: '#5BB8F5',
        accentDim: '#1E3A52',
        onAccent: '#08121C',
        gain: '#34D877',
        loss: '#F45B69',
        grid: '#232B36',
        border: '#2A3341',
        muted: '#8A94A3',
        text: '#EDF1F5',
        surface: '#171C24',
        surface2: '#1F2630',
      };
    }
    const cs = getComputedStyle(document.documentElement);
    const read = (token: string, fallback: string) => cs.getPropertyValue(token).trim() || fallback;
    return {
      accent: read('--accent', '#5BB8F5'),
      accentDim: read('--accent-dim', '#1E3A52'),
      onAccent: read('--on-accent', '#08121C'),
      gain: read('--gain', '#34D877'),
      loss: read('--loss', '#F45B69'),
      grid: read('--grid', '#232B36'),
      border: read('--border', '#2A3341'),
      muted: read('--muted', '#8A94A3'),
      text: read('--text', '#EDF1F5'),
      surface: read('--surface', '#171C24'),
      surface2: read('--surface-2', '#1F2630'),
    };
  }, [theme]);

  // SVG layout coordinates
  const svgW = Math.max(220, Math.round(stageSize.width));
  const svgH = Math.max(150, Math.round(stageSize.height));
  const plotLeft = AXIS_LEFT;
  const plotWidth = Math.max(60, svgW - AXIS_LEFT - PAD_RIGHT);
  const plotTop = PAD_TOP;
  const plotBottom = Math.max(plotTop + 70, svgH - X_AXIS_H - SCROLLBAR_H);
  const plotHeight = plotBottom - plotTop;

  const vp = clampViewport(viewport, count);
  const slotPx = count > 0 ? plotWidth / vp.span : plotWidth;
  const { first: visFirst, last: visLast } = visibleIndexRange(vp, count);

  const indexToCx = useCallback(
    (index: number) => plotLeft + ((index + 0.5 - vp.start) / vp.span) * plotWidth,
    [plotLeft, plotWidth, vp.start, vp.span],
  );

  // Selected item detail data for the compact left sidebar
  const selectedDetail = useMemo<ChartDetailData | null>(() => {
    if (selectedIndex === null || selectedIndex < 0 || selectedIndex >= count) return null;
    if (request.kind === 'strength') {
      return buildCandleDetail(candles[selectedIndex], metric, period);
    }
    if (request.kind === 'volume') {
      const prev = selectedIndex > 0 ? volumePeriods[selectedIndex - 1] : null;
      return buildVolumeDetail(volumePeriods[selectedIndex], prev, period, request.scope === 'all');
    }
    if (request.kind === 'bodyweight') {
      return buildBodyweightDetail(bodyweightSorted, selectedIndex);
    }
    const monthTotal = monthlyDays.reduce((sum, d) => sum + d.count, 0);
    return buildMonthlyDayDetail(monthlyDays[selectedIndex], monthTotal);
  }, [selectedIndex, count, request, candles, metric, period, volumePeriods, bodyweightSorted, monthlyDays]);

  // Gesture state for multi-touch pinch zoom, drag pan, flick inertia, and tap selection
  const gestureRef = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    mode: 'idle' | 'single' | 'pinch';
    wasPinch: boolean;
    suppressClick: boolean;
    startSingle: {
      x: number;
      y: number;
      viewport: Viewport;
      moved: boolean;
      lastX: number;
      lastTime: number;
      velocityPxPerMs: number;
    } | null;
    startPinch: {
      dist: number;
      midX: number;
      viewport: Viewport;
    } | null;
    inertiaRaf: number | null;
  }>({
    pointers: new Map(),
    mode: 'idle',
    wasPinch: false,
    suppressClick: false,
    startSingle: null,
    startPinch: null,
    inertiaRaf: null,
  });

  const stopInertia = useCallback(() => {
    const g = gestureRef.current;
    if (g.inertiaRaf !== null) {
      cancelAnimationFrame(g.inertiaRaf);
      g.inertiaRaf = null;
    }
  }, []);

  useEffect(() => () => stopInertia(), [stopInertia]);

  const toStageLocal = useCallback(
    (clientX: number, clientY: number) => {
      const el = stageRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      return clientToLocal(clientX, clientY, rect, isCssRotated);
    },
    [isCssRotated],
  );

  // Keep latest geometry refs for window listeners
  const layoutRef = useRef({ plotLeft, plotWidth, count });
  layoutRef.current = { plotLeft, plotWidth, count };

  const startInertia = useCallback((initialVelocityPxPerMs: number) => {
    stopInertia();
    let velocity = initialVelocityPxPerMs;
    let prevTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(48, Math.max(1, now - prevTime));
      prevTime = now;
      const { plotWidth: pw, count: c } = layoutRef.current;
      if (pw <= 0 || c <= 0 || Math.abs(velocity) < 0.025) {
        gestureRef.current.inertiaRaf = null;
        return;
      }
      const dx = velocity * dt;
      const prevVp = viewportRef.current;
      const nextVp = panViewport(prevVp, c, -dx / pw);
      if (Math.abs(nextVp.start - prevVp.start) < 1e-5) {
        gestureRef.current.inertiaRaf = null;
        return;
      }
      setViewport(nextVp);
      velocity *= Math.pow(0.91, dt / 16);
      gestureRef.current.inertiaRaf = requestAnimationFrame(step);
    };

    gestureRef.current.inertiaRaf = requestAnimationFrame(step);
  }, [stopInertia]);

  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      stopInertia();
      const g = gestureRef.current;
      const pt = toStageLocal(event.clientX, event.clientY);
      g.pointers.set(event.pointerId, pt);

      if (g.pointers.size === 1) {
        g.mode = 'single';
        g.wasPinch = false;
        g.suppressClick = false;
        g.startPinch = null;
        g.startSingle = {
          x: pt.x,
          y: pt.y,
          viewport: viewportRef.current,
          moved: false,
          lastX: pt.x,
          lastTime: performance.now(),
          velocityPxPerMs: 0,
        };
      } else if (g.pointers.size >= 2) {
        const [p1, p2] = Array.from(g.pointers.values());
        g.mode = 'pinch';
        g.wasPinch = true;
        g.suppressClick = true;
        g.startSingle = null;
        g.startPinch = {
          dist: Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          midX: (p1.x + p2.x) / 2,
          viewport: viewportRef.current,
        };
        setIsDragging(false);
      }
    },
    [stopInertia, toStageLocal],
  );

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g.pointers.has(event.pointerId)) return;
      const pt = toStageLocal(event.clientX, event.clientY);
      g.pointers.set(event.pointerId, pt);
      const { plotLeft: pl, plotWidth: pw, count: c } = layoutRef.current;
      if (c <= 0 || pw <= 0) return;

      if (g.mode === 'pinch' && g.pointers.size >= 2 && g.startPinch) {
        const [p1, p2] = Array.from(g.pointers.values());
        const curDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const curMidX = (p1.x + p2.x) / 2;
        const scaleFactor = curDist / g.startPinch.dist;
        const initialMidRatio = (g.startPinch.midX - pl) / pw;
        const anchorIndex = g.startPinch.viewport.start + initialMidRatio * g.startPinch.viewport.span;
        const nextSpan = Math.min(c, Math.max(getMinSpan(c), g.startPinch.viewport.span / scaleFactor));
        const currentMidRatio = (curMidX - pl) / pw;
        const nextStart = anchorIndex - currentMidRatio * nextSpan;
        setViewport(clampViewport({ start: nextStart, span: nextSpan }, c));
      } else if (g.mode === 'single' && g.startSingle) {
        const dx = pt.x - g.startSingle.x;
        const dy = pt.y - g.startSingle.y;
        if (!g.startSingle.moved && Math.hypot(dx, dy) > TAP_TOLERANCE_PX) {
          g.startSingle.moved = true;
          g.suppressClick = true;
          setIsDragging(true);
        }
        if (g.startSingle.moved) {
          const now = performance.now();
          const dt = Math.max(1, now - g.startSingle.lastTime);
          const instantV = (pt.x - g.startSingle.lastX) / dt;
          g.startSingle.velocityPxPerMs = g.startSingle.velocityPxPerMs * 0.4 + instantV * 0.6;
          g.startSingle.lastX = pt.x;
          g.startSingle.lastTime = now;
          setViewport(panViewport(g.startSingle.viewport, c, -dx / pw));
        }
      }
    };

    const finishPointer = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g.pointers.has(event.pointerId)) return;
      const pt = toStageLocal(event.clientX, event.clientY);
      g.pointers.delete(event.pointerId);

      const { plotLeft: pl, plotWidth: pw, count: c } = layoutRef.current;

      if (event.type === 'pointerup' && g.mode === 'single' && g.startSingle && !g.wasPinch) {
        if (!g.startSingle.moved) {
          const idx = indexFromLocalX(pt.x, pl, pw, viewportRef.current, c);
          if (idx !== null) {
            setSelectedIndex(idx);
          }
        } else if (
          Math.abs(g.startSingle.velocityPxPerMs) > 0.14 &&
          viewportRef.current.span < c - 0.01
        ) {
          startInertia(g.startSingle.velocityPxPerMs);
        }
      }

      if (g.pointers.size === 1) {
        const [remaining] = Array.from(g.pointers.values());
        g.mode = 'single';
        g.startPinch = null;
        g.startSingle = {
          x: remaining.x,
          y: remaining.y,
          viewport: viewportRef.current,
          moved: true,
          lastX: remaining.x,
          lastTime: performance.now(),
          velocityPxPerMs: 0,
        };
      } else if (g.pointers.size === 0) {
        g.mode = 'idle';
        g.startSingle = null;
        g.startPinch = null;
        setIsDragging(false);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishPointer);
    window.addEventListener('pointercancel', finishPointer);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishPointer);
      window.removeEventListener('pointercancel', finishPointer);
    };
  }, [startInertia, toStageLocal]);

  // Desktop mouse wheel zoom & trackpad pan (non-passive so browser page doesn't scroll)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const { plotLeft: pl, plotWidth: pw, count: c } = layoutRef.current;
      if (c <= 0 || pw <= 0) return;
      event.preventDefault();
      stopInertia();
      const pt = toStageLocal(event.clientX, event.clientY);
      if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        setViewport(prev => panViewport(prev, c, event.deltaX / pw));
      } else {
        const scaleFactor = Math.exp(-event.deltaY * 0.0025);
        const anchorRatio = (pt.x - pl) / pw;
        setViewport(prev => zoomViewportAt(prev, c, scaleFactor, anchorRatio));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [stopInertia, toStageLocal]);

  const isZoomed = count > 0 && vp.span < count - 0.05;
  const zoomRatio = count > 0 ? count / vp.span : 1;

  const handleResetZoom = () => {
    stopInertia();
    setViewport({ start: 0, span: Math.max(1, count) });
  };

  // Top bar heading copy
  const heading = useMemo(() => {
    if (request.kind === 'strength') {
      return {
        title: request.exercise.name,
        subtitle: `Strength · ${metric === 'weight' ? 'Weight' : 'Reps'}`,
      };
    }
    if (request.kind === 'volume') {
      return {
        title: request.title,
        subtitle: request.subtitle ?? (request.scope === 'all' ? 'Total Volume' : 'Volume'),
      };
    }
    if (request.kind === 'bodyweight') {
      const latest = bodyweightSorted[bodyweightSorted.length - 1];
      return {
        title: 'Bodyweight',
        subtitle: latest ? `${latest.kg.toFixed(2)} kg · ${bodyweightSorted.length} logs` : 'Bodyweight',
      };
    }
    const today = new Date(`${request.todayKey}T00:00:00Z`);
    const monthName = MONTHS_FULL[today.getUTCMonth()];
    const total = monthlyDays.reduce((s, d) => s + d.count, 0);
    return {
      title: `Workouts · ${monthName} ${today.getUTCFullYear()}`,
      subtitle: `${total} workout${total !== 1 ? 's' : ''}`,
    };
  }, [request, metric, bodyweightSorted, monthlyDays]);

  // Compute detailed timeline ticks for bottom axis
  const timelineTicks = useMemo<{ index: number; cx: number; label: TimelineTickLabel }[]>(() => {
    if (count === 0 || visLast < visFirst) return [];
    const minSpacing =
      request.kind === 'strength' || request.kind === 'volume'
        ? period === 'Week'
          ? 94
          : period === 'Day'
            ? 74
            : 54
        : request.kind === 'bodyweight'
          ? 76
          : 64;

    const indices = selectTimelineTicks(visFirst, visLast, slotPx, minSpacing);

    // Count visible bodyweight entries per calendar day so multi-entry days show exact times
    const visibleDayCounts = new Map<string, number>();
    if (request.kind === 'bodyweight') {
      for (let i = visFirst; i <= visLast; i++) {
        const dk = localDayKey(bodyweightSorted[i].at);
        visibleDayCounts.set(dk, (visibleDayCounts.get(dk) ?? 0) + 1);
      }
    }

    let lastYear: number | null = null;
    return indices.map((idx, pos) => {
      const cx = indexToCx(idx);
      let label: TimelineTickLabel;

      if (request.kind === 'strength' || request.kind === 'volume') {
        const key = request.kind === 'strength' ? candles[idx].key : volumePeriods[idx].key;
        const yr = parsePeriodKeyYear(key, period);
        const showYear = period !== 'Year' && (pos === 0 || (yr !== null && yr !== lastYear) || indices.length <= 5);
        if (yr !== null) lastYear = yr;
        label = formatPeriodAxisLabel(key, period, slotPx, showYear);
      } else if (request.kind === 'bodyweight') {
        const at = bodyweightSorted[idx].at;
        const yr = new Date(at).getFullYear();
        const showYear = pos === 0 || yr !== lastYear || indices.length <= 5;
        lastYear = yr;
        const showTime = (visibleDayCounts.get(localDayKey(at)) ?? 0) > 1 || slotPx >= 110;
        label = formatBodyweightAxisLabel(at, slotPx, showTime, showYear);
      } else {
        const day = monthlyDays[idx];
        label = formatMonthlyDayAxisLabel(day, slotPx, pos === 0);
      }

      return { index: idx, cx, label };
    });
  }, [
    count,
    visFirst,
    visLast,
    slotPx,
    request.kind,
    period,
    candles,
    volumePeriods,
    bodyweightSorted,
    monthlyDays,
    indexToCx,
  ]);

  // Render chart contents inside SVG
  const renderPlot = () => {
    if (count === 0) return null;

    // Slice of visible indices for dynamic Y-axis scaling
    const visSliceStart = Math.max(0, visFirst);
    const visSliceEnd = Math.min(count, visLast + 1);

    if (request.kind === 'strength') {
      const visibleCandles = candles.slice(visSliceStart, visSliceEnd);
      const showVolumePane = metric === 'weight';
      const volGap = showVolumePane ? 10 : 0;
      const volH = showVolumePane ? Math.min(60, Math.max(30, Math.round(plotHeight * 0.22))) : 0;
      const priceH = plotHeight - volH - volGap;
      const volTop = plotTop + priceH + volGap;

      const scale = priceScale(visibleCandles, priceH);
      const yPrice = (v: number) => plotTop + scale.y(v);
      const volMax = visibleCandles.reduce((m, c) => Math.max(m, c.volumeKg), 0) || 1;

      const candleW = Math.max(2, Math.min(44, Math.round(slotPx * 0.62)));
      const wickW = candleW >= 8 ? 2 : 1.25;
      const selectedCandle =
        selectedIndex !== null && selectedIndex >= 0 && selectedIndex < candles.length
          ? candles[selectedIndex]
          : null;
      const selCx = selectedIndex !== null ? indexToCx(selectedIndex) : null;
      const selY = selectedCandle ? yPrice(selectedCandle.c) : null;

      return (
        <>
          {/* Horizontal gridlines & left Y-axis labels */}
          {scale.lines.map((v, i) => {
            const gy = yPrice(v);
            return (
              <g key={i}>
                <line x1={plotLeft} x2={plotLeft + plotWidth} y1={gy} y2={gy} stroke={colors.grid} strokeWidth="0.75" />
                <text
                  x={plotLeft - 6}
                  y={gy + 3.5}
                  textAnchor="end"
                  fill={colors.muted}
                  fontSize="10"
                  fontFamily="var(--font-display)"
                >
                  {metric === 'weight' ? v.toFixed(1) : Math.round(v)}
                </text>
              </g>
            );
          })}

          {/* Separator between price pane and volume pane */}
          {showVolumePane && (
            <>
              <line
                x1={plotLeft}
                x2={plotLeft + plotWidth}
                y1={volTop - volGap / 2}
                y2={volTop - volGap / 2}
                stroke={colors.grid}
                strokeWidth="0.75"
              />
              <text
                x={plotLeft - 6}
                y={volTop + 10}
                textAnchor="end"
                fill={colors.muted}
                fontSize="8.5"
                fontFamily="var(--font-display)"
              >
                VOL
              </text>
            </>
          )}

          {/* Clipped plot primitives */}
          <g clipPath={`url(#${clipId})`}>
            {/* Vertical tick guidelines */}
            {timelineTicks.map(t => (
              <line
                key={`vg-${t.index}`}
                x1={t.cx}
                x2={t.cx}
                y1={plotTop}
                y2={plotBottom}
                stroke={colors.grid}
                strokeWidth="0.6"
                strokeDasharray="2 3"
                opacity="0.6"
              />
            ))}

            {/* Selected candle highlight band & crosshairs */}
            {selCx !== null && selY !== null && (
              <>
                <rect
                  x={selCx - Math.max(candleW, slotPx) / 2}
                  y={plotTop}
                  width={Math.max(candleW, slotPx)}
                  height={plotHeight}
                  fill={colors.accent}
                  opacity="0.1"
                />
                <line
                  x1={selCx}
                  x2={selCx}
                  y1={plotTop}
                  y2={plotBottom}
                  stroke={colors.accent}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.7"
                />
                <line
                  x1={plotLeft}
                  x2={plotLeft + plotWidth}
                  y1={selY}
                  y2={selY}
                  stroke={colors.accent}
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  opacity="0.7"
                />
              </>
            )}

            {/* Lower volume histogram */}
            {showVolumePane &&
              visibleCandles.map((c, offset) => {
                const idx = visSliceStart + offset;
                const cx = indexToCx(idx);
                const barH = volMax > 0 ? (c.volumeKg / volMax) * volH : 0;
                const isSel = selectedIndex === idx;
                return (
                  <rect
                    key={`vol-${c.key}`}
                    x={cx - candleW / 2}
                    y={volTop + volH - Math.max(1, barH)}
                    width={candleW}
                    height={Math.max(1, barH)}
                    fill={c.up ? colors.gain : colors.loss}
                    opacity={isSel ? 0.65 : c.up ? 0.32 : 0.26}
                    rx={1.5}
                  />
                );
              })}

            {/* Candlesticks + keyboard-accessible hit columns */}
            {visibleCandles.map((c, offset) => {
              const idx = visSliceStart + offset;
              const cx = indexToCx(idx);
              const color = c.up ? colors.gain : colors.loss;
              const bodyTop = yPrice(Math.max(c.o, c.c));
              const bodyBottom = yPrice(Math.min(c.o, c.c));
              const bodyH = Math.max(1.5, bodyBottom - bodyTop);
              const highY = yPrice(c.h);
              const lowY = yPrice(c.l);
              const isSel = selectedIndex === idx;
              const hitW = Math.max(slotPx, 20);

              return (
                <g key={c.key}>
                  {hasWick(c) && (
                    <line x1={cx} x2={cx} y1={highY} y2={lowY} stroke={color} strokeWidth={wickW} />
                  )}
                  <rect
                    x={cx - candleW / 2}
                    y={bodyTop}
                    width={candleW}
                    height={bodyH}
                    fill={color}
                    stroke={isSel ? colors.text : undefined}
                    strokeWidth={isSel ? 1.2 : 0}
                    rx={Math.min(3, candleW / 3)}
                  />
                  <ChartPointButton
                    x={cx - hitW / 2}
                    y={plotTop}
                    width={hitW}
                    height={plotHeight}
                    label={formatPeriodPointLabel(c.key, c.full, period)}
                    pressed={isSel}
                    onSelect={() => setSelectedIndex(idx)}
                  />
                </g>
              );
            })}
          </g>

          {/* Active close-value pill on left Y-axis */}
          {selectedCandle && selY !== null && selY >= plotTop && selY <= plotTop + priceH && (
            <g>
              <rect x={2} y={selY - 8.5} width={plotLeft - 6} height={17} rx={4} fill={colors.accent} />
              <text
                x={plotLeft - 7}
                y={selY + 3.5}
                textAnchor="end"
                fill={colors.onAccent}
                fontSize="10"
                fontWeight="700"
                fontFamily="var(--font-display)"
              >
                {metric === 'weight' ? selectedCandle.c.toFixed(1) : Math.round(selectedCandle.c)}
              </text>
            </g>
          )}
        </>
      );
    }

    if (request.kind === 'volume') {
      const visibleBars = volumePeriods.slice(visSliceStart, visSliceEnd);
      const maxV = visibleBars.reduce((m, d) => Math.max(m, d.volumeKg), 0);
      const scale = zeroBasedScale(maxV, plotHeight, 4);
      const yVol = (v: number) => plotTop + scale.y(v);
      const barW = Math.max(2, Math.min(48, Math.round(slotPx * 0.68)));
      const selectedItem =
        selectedIndex !== null && selectedIndex >= 0 && selectedIndex < volumePeriods.length
          ? volumePeriods[selectedIndex]
          : null;
      const selCx = selectedIndex !== null ? indexToCx(selectedIndex) : null;
      const selY = selectedItem ? yVol(selectedItem.volumeKg) : null;

      return (
        <>
          {scale.lines.map((v, i) => {
            const gy = yVol(v);
            return (
              <g key={i}>
                <line x1={plotLeft} x2={plotLeft + plotWidth} y1={gy} y2={gy} stroke={colors.grid} strokeWidth="0.75" />
                <text
                  x={plotLeft - 6}
                  y={gy + 3.5}
                  textAnchor="end"
                  fill={colors.muted}
                  fontSize="10"
                  fontFamily="var(--font-display)"
                >
                  {formatCompactNumber(v)}
                </text>
              </g>
            );
          })}

          <g clipPath={`url(#${clipId})`}>
            {timelineTicks.map(t => (
              <line
                key={`vg-${t.index}`}
                x1={t.cx}
                x2={t.cx}
                y1={plotTop}
                y2={plotBottom}
                stroke={colors.grid}
                strokeWidth="0.6"
                strokeDasharray="2 3"
                opacity="0.6"
              />
            ))}

            {selCx !== null && selY !== null && (
              <>
                <rect
                  x={selCx - Math.max(barW, slotPx) / 2}
                  y={plotTop}
                  width={Math.max(barW, slotPx)}
                  height={plotHeight}
                  fill={colors.accent}
                  opacity="0.1"
                />
                <line
                  x1={plotLeft}
                  x2={plotLeft + plotWidth}
                  y1={selY}
                  y2={selY}
                  stroke={colors.accent}
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  opacity="0.7"
                />
              </>
            )}

            {visibleBars.map((d, offset) => {
              const idx = visSliceStart + offset;
              const cx = indexToCx(idx);
              const topY = yVol(d.volumeKg);
              const barH = Math.max(1.5, plotBottom - topY);
              const isSel = selectedIndex === idx;
              const hitW = Math.max(slotPx, 20);
              return (
                <g key={d.key}>
                  <rect
                    x={cx - barW / 2}
                    y={plotBottom - barH}
                    width={barW}
                    height={barH}
                    fill={colors.accent}
                    opacity={isSel ? 1 : 0.78}
                    stroke={isSel ? colors.text : undefined}
                    strokeWidth={isSel ? 1.2 : 0}
                    rx={Math.min(3, barW / 3)}
                  />
                  <ChartPointButton
                    x={cx - hitW / 2}
                    y={plotTop}
                    width={hitW}
                    height={plotHeight}
                    label={`${formatPeriodPointLabel(d.key, d.label, period)} · ${Math.round(d.volumeKg)} kg`}
                    pressed={isSel}
                    onSelect={() => setSelectedIndex(idx)}
                  />
                </g>
              );
            })}
          </g>

          {selectedItem && selY !== null && (
            <g>
              <rect x={2} y={selY - 8.5} width={plotLeft - 6} height={17} rx={4} fill={colors.accent} />
              <text
                x={plotLeft - 7}
                y={selY + 3.5}
                textAnchor="end"
                fill={colors.onAccent}
                fontSize="10"
                fontWeight="700"
                fontFamily="var(--font-display)"
              >
                {formatCompactNumber(selectedItem.volumeKg)}
              </text>
            </g>
          )}
        </>
      );
    }

    if (request.kind === 'bodyweight') {
      // Include one neighboring point on each side so the line extends cleanly to the clipped edges
      const renderStart = Math.max(0, visSliceStart - 1);
      const renderEnd = Math.min(bodyweightSorted.length, visSliceEnd + 1);
      const visibleSlice = bodyweightSorted.slice(visSliceStart, visSliceEnd);
      const scale = rangeScale(visibleSlice.map(d => d.kg), plotHeight, 0.8, 4);
      const yBw = (v: number) => plotTop + scale.y(v);

      const linePoints = bodyweightSorted.slice(renderStart, renderEnd).map((d, offset) => {
        const idx = renderStart + offset;
        return { idx, d, cx: indexToCx(idx), cy: yBw(d.kg) };
      });
      const pathD = linePoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx} ${p.cy}`).join(' ');
      const areaD =
        linePoints.length >= 2
          ? `${pathD} L ${linePoints[linePoints.length - 1].cx} ${plotBottom} L ${linePoints[0].cx} ${plotBottom} Z`
          : '';

      const selectedEntry =
        selectedIndex !== null && selectedIndex >= 0 && selectedIndex < bodyweightSorted.length
          ? bodyweightSorted[selectedIndex]
          : null;
      const selCx = selectedIndex !== null ? indexToCx(selectedIndex) : null;
      const selY = selectedEntry ? yBw(selectedEntry.kg) : null;
      const dotR = slotPx >= 28 ? 4 : slotPx >= 12 ? 3 : 2.2;

      return (
        <>
          <defs>
            <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={colors.accent} stopOpacity="0.24" />
              <stop offset="100%" stopColor={colors.accent} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {scale.lines.map((v, i) => {
            const gy = yBw(v);
            return (
              <g key={i}>
                <line x1={plotLeft} x2={plotLeft + plotWidth} y1={gy} y2={gy} stroke={colors.grid} strokeWidth="0.75" />
                <text
                  x={plotLeft - 6}
                  y={gy + 3.5}
                  textAnchor="end"
                  fill={colors.muted}
                  fontSize="10"
                  fontFamily="var(--font-display)"
                >
                  {v.toFixed(1)}
                </text>
              </g>
            );
          })}

          <g clipPath={`url(#${clipId})`}>
            {timelineTicks.map(t => (
              <line
                key={`vg-${t.index}`}
                x1={t.cx}
                x2={t.cx}
                y1={plotTop}
                y2={plotBottom}
                stroke={colors.grid}
                strokeWidth="0.6"
                strokeDasharray="2 3"
                opacity="0.6"
              />
            ))}

            {areaD && <path d={areaD} fill={`url(#${areaGradId})`} />}
            {pathD && (
              <path
                d={pathD}
                fill="none"
                stroke={colors.accent}
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {selCx !== null && selY !== null && (
              <>
                <line
                  x1={selCx}
                  x2={selCx}
                  y1={plotTop}
                  y2={plotBottom}
                  stroke={colors.accent}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.75"
                />
                <line
                  x1={plotLeft}
                  x2={plotLeft + plotWidth}
                  y1={selY}
                  y2={selY}
                  stroke={colors.accent}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.75"
                />
              </>
            )}

            {linePoints.map(({ idx, d, cx, cy }) => {
              const isSel = selectedIndex === idx;
              const hitW = Math.max(slotPx, 20);
              return (
                <g key={d.id ?? `${d.at}-${idx}`}>
                  {isSel && (
                    <circle cx={cx} cy={cy} r={dotR + 5} fill={colors.accent} opacity="0.22" />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isSel ? dotR + 1.8 : dotR}
                    fill={colors.accent}
                    stroke={isSel ? colors.text : colors.surface}
                    strokeWidth={isSel ? 1.8 : 1}
                  />
                  <ChartPointButton
                    x={cx - hitW / 2}
                    y={plotTop}
                    width={hitW}
                    height={plotHeight}
                    label={formatBodyweightPointLabel(d)}
                    pressed={isSel}
                    onSelect={() => setSelectedIndex(idx)}
                  />
                </g>
              );
            })}
          </g>

          {selectedEntry && selY !== null && selY >= plotTop && selY <= plotBottom && (
            <g>
              <rect x={2} y={selY - 8.5} width={plotLeft - 6} height={17} rx={4} fill={colors.accent} />
              <text
                x={plotLeft - 7}
                y={selY + 3.5}
                textAnchor="end"
                fill={colors.onAccent}
                fontSize="10"
                fontWeight="700"
                fontFamily="var(--font-display)"
              >
                {selectedEntry.kg.toFixed(1)}
              </text>
            </g>
          )}
        </>
      );
    }

    // Monthly Workouts bar chart (from Home screen)
    const visibleDays = monthlyDays.slice(visSliceStart, visSliceEnd);
    const maxCount = Math.max(1, visibleDays.reduce((m, d) => Math.max(m, d.count), 0));
    const scale = zeroBasedScale(maxCount, plotHeight, Math.min(4, maxCount));
    const yCount = (v: number) => plotTop + scale.y(v);
    const barW = Math.max(3, Math.min(42, Math.round(slotPx * 0.66)));
    const selectedDay =
      selectedIndex !== null && selectedIndex >= 0 && selectedIndex < monthlyDays.length
        ? monthlyDays[selectedIndex]
        : null;
    const selCx = selectedIndex !== null ? indexToCx(selectedIndex) : null;

    return (
      <>
        {scale.lines.map((v, i) => {
          const gy = yCount(v);
          return (
            <g key={i}>
              <line x1={plotLeft} x2={plotLeft + plotWidth} y1={gy} y2={gy} stroke={colors.grid} strokeWidth="0.75" />
              <text
                x={plotLeft - 6}
                y={gy + 3.5}
                textAnchor="end"
                fill={colors.muted}
                fontSize="10"
                fontFamily="var(--font-display)"
              >
                {Number.isInteger(v) ? v : v.toFixed(1)}
              </text>
            </g>
          );
        })}

        <g clipPath={`url(#${clipId})`}>
          {timelineTicks.map(t => (
            <line
              key={`vg-${t.index}`}
              x1={t.cx}
              x2={t.cx}
              y1={plotTop}
              y2={plotBottom}
              stroke={colors.grid}
              strokeWidth="0.6"
              strokeDasharray="2 3"
              opacity="0.6"
            />
          ))}

          {selCx !== null && (
            <rect
              x={selCx - Math.max(barW, slotPx) / 2}
              y={plotTop}
              width={Math.max(barW, slotPx)}
              height={plotHeight}
              fill={colors.accent}
              opacity="0.1"
            />
          )}

          {visibleDays.map((d, offset) => {
            const idx = visSliceStart + offset;
            const cx = indexToCx(idx);
            const hasWorkout = d.count > 0;
            const barH = hasWorkout ? Math.max(4, plotBottom - yCount(d.count)) : 3;
            const isSel = selectedIndex === idx;
            const hitW = Math.max(slotPx, 18);
            const fill = hasWorkout
              ? colors.accent
              : d.isToday
                ? colors.accentDim
                : colors.surface2;

            return (
              <g key={d.key}>
                <rect
                  x={cx - barW / 2}
                  y={plotBottom - barH}
                  width={barW}
                  height={barH}
                  fill={fill}
                  opacity={isSel ? 1 : hasWorkout ? 0.85 : 0.6}
                  stroke={isSel ? colors.text : d.isToday && !hasWorkout ? colors.accent : undefined}
                  strokeWidth={isSel ? 1.2 : d.isToday && !hasWorkout ? 1 : 0}
                  rx={Math.min(3, barW / 3)}
                />
                <ChartPointButton
                  x={cx - hitW / 2}
                  y={plotTop}
                  width={hitW}
                  height={plotHeight}
                  label={formatMonthlyDayPointLabel(d)}
                  pressed={isSel}
                  onSelect={() => setSelectedIndex(idx)}
                />
              </g>
            );
          })}
        </g>

        {selectedDay && (
          <g>
            <rect
              x={2}
              y={yCount(selectedDay.count) - 8.5}
              width={plotLeft - 6}
              height={17}
              rx={4}
              fill={colors.accent}
            />
            <text
              x={plotLeft - 7}
              y={yCount(selectedDay.count) + 3.5}
              textAnchor="end"
              fill={colors.onAccent}
              fontSize="10"
              fontWeight="700"
              fontFamily="var(--font-display)"
            >
              {selectedDay.count}
            </text>
          </g>
        )}
      </>
    );
  };

  // Rotated shell CSS custom properties for exact viewport pixel sizing
  const rotatedStyle: CSSProperties | undefined = isCssRotated
    ? ({
        '--expanded-rot-w': `${viewportHeight}px`,
        '--expanded-rot-h': `${viewportWidth}px`,
      } as CSSProperties)
    : undefined;

  // Timeline overview scrollbar thumb when zoomed
  const thumbWidthRatio = count > 0 ? Math.min(1, vp.span / count) : 1;
  const thumbLeftRatio = count > 0 ? vp.start / count : 0;

  return (
    <div className="expanded-graph-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${heading.title} expanded landscape graph`}
        className={`expanded-graph-shell${isCssRotated ? ' is-rotated' : ''}`}
        style={rotatedStyle}
      >
      {/* Compact top bar with controls and top-right X close button */}
      <header className="expanded-graph-topbar">
        <div className="expanded-graph-heading">
          <h2 className="expanded-graph-title">{heading.title}</h2>
          <span className="expanded-graph-subtitle">{heading.subtitle}</span>
        </div>

        <div className="expanded-graph-controls">
          {(request.kind === 'strength' || request.kind === 'volume') && (
            <div className="expanded-graph-segmented" role="group" aria-label="Time period">
              {PERIODS.map(p => (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={period === p.key}
                  className={`expanded-graph-seg-btn${period === p.key ? ' is-active' : ''}`}
                  onClick={() => setPeriod(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}

          {request.kind === 'strength' && (
            <div className="expanded-graph-segmented" role="group" aria-label="Strength metric">
              {METRICS.map(m => (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={metric === m.key}
                  className={`expanded-graph-seg-btn${metric === m.key ? ' is-active' : ''}`}
                  onClick={() => setMetric(m.key)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}

          {isZoomed && (
            <button
              type="button"
              className="expanded-graph-reset-btn"
              onClick={handleResetZoom}
              aria-label="Reset zoom to full timeline"
            >
              {zoomRatio.toFixed(1)}× · Reset
            </button>
          )}

          <button
            type="button"
            data-expanded-graph-close=""
            className="expanded-graph-close-btn"
            onClick={onClose}
            aria-label="Close expanded graph"
          >
            ✕
          </button>
        </div>
      </header>

      {/* Main horizontal body: compact left details section + full-flex right graph */}
      <div className="expanded-graph-body">
        {selectedDetail && (
          <aside
            className="expanded-graph-details"
            role="region"
            aria-label={`${selectedDetail.title} details`}
          >
            <div className="expanded-graph-details-header">
              <div className="expanded-graph-details-heading">
                <div className="expanded-graph-details-title">{selectedDetail.title}</div>
                {selectedDetail.subtitle && (
                  <div className="expanded-graph-details-subtitle">{selectedDetail.subtitle}</div>
                )}
              </div>
              <button
                type="button"
                className="expanded-graph-details-close"
                onClick={() => setSelectedIndex(null)}
                aria-label="Close chart details"
              >
                ✕
              </button>
            </div>
            <div className="expanded-graph-details-content">
              {selectedDetail.notes && selectedDetail.notes.length > 0 && (
                <div className="expanded-graph-details-notes">
                  <div className="expanded-graph-details-notes-heading">
                    {selectedDetail.notes.length === 1
                      ? 'Workout Note'
                      : `Workout Notes (${selectedDetail.notes.length})`}
                  </div>
                  <div className="expanded-graph-note-list">
                    {selectedDetail.notes.map((entry, idx) => (
                      <div key={idx} className="expanded-graph-note-item">
                        {entry.label && (
                          <div className="expanded-graph-note-date">{entry.label}</div>
                        )}
                        <div className="expanded-graph-note-text">{entry.text}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <dl className="expanded-graph-details-list">
                {selectedDetail.stats.map(({ label, value, color }) => (
                  <div key={label} className="expanded-graph-details-row">
                    <dt>{label}</dt>
                    <dd style={color ? { color } : undefined}>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </aside>
        )}

        <div
          ref={stageRef}
          className={`expanded-graph-stage${isDragging ? ' is-dragging' : ''}`}
          onPointerDown={handleStagePointerDown}
          onClickCapture={event => {
            if (gestureRef.current.suppressClick) {
              event.preventDefault();
              event.stopPropagation();
              gestureRef.current.suppressClick = false;
            }
          }}
          onContextMenu={e => e.preventDefault()}
        >
          {count === 0 ? (
            <div className="expanded-graph-empty">No data for this period.</div>
          ) : (
            <svg
              className="expanded-graph-svg"
              width={svgW}
              height={svgH}
              viewBox={`0 0 ${svgW} ${svgH}`}
            >
              <defs>
                <clipPath id={clipId}>
                  <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} />
                </clipPath>
              </defs>

              {/* Left Y-axis & bottom X-axis baselines */}
              <line
                x1={plotLeft}
                x2={plotLeft}
                y1={plotTop}
                y2={plotBottom}
                stroke={colors.border}
                strokeWidth="1"
              />
              <line
                x1={plotLeft}
                x2={plotLeft + plotWidth}
                y1={plotBottom}
                y2={plotBottom}
                stroke={colors.border}
                strokeWidth="1"
              />

              {renderPlot()}

              {/* Detailed accurate bottom timeline dates */}
              {timelineTicks.map(t => {
                if (t.cx < plotLeft - 4 || t.cx > plotLeft + plotWidth + 4) return null;
                const nearLeft = t.cx < plotLeft + 52;
                const nearRight = t.cx > plotLeft + plotWidth - 52;
                const anchor = nearLeft ? 'start' : nearRight ? 'end' : 'middle';
                const labelX = nearLeft
                  ? Math.max(plotLeft, t.cx)
                  : nearRight
                    ? Math.min(plotLeft + plotWidth, t.cx)
                    : t.cx;
                return (
                  <g key={`xtick-${t.index}`}>
                    <line
                      x1={t.cx}
                      x2={t.cx}
                      y1={plotBottom}
                      y2={plotBottom + 4}
                      stroke={colors.border}
                      strokeWidth="1"
                    />
                    <text
                      x={labelX}
                      y={plotBottom + 15}
                      textAnchor={anchor}
                      fill={colors.text}
                      fontSize="10"
                      fontWeight="600"
                      opacity="0.88"
                    >
                      {t.label.primary}
                    </text>
                    {t.label.secondary && (
                      <text
                        x={labelX}
                        y={plotBottom + 26}
                        textAnchor={anchor}
                        fill={colors.muted}
                        fontSize="9"
                        fontFamily="var(--font-display)"
                      >
                        {t.label.secondary}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Timeline position indicator bar when zoomed */}
              {isZoomed && (
                <g>
                  <rect
                    x={plotLeft}
                    y={svgH - 5}
                    width={plotWidth}
                    height={3}
                    rx={1.5}
                    fill={colors.surface2}
                  />
                  <rect
                    x={plotLeft + thumbLeftRatio * plotWidth}
                    y={svgH - 5}
                    width={Math.max(18, thumbWidthRatio * plotWidth)}
                    height={3}
                    rx={1.5}
                    fill={colors.accent}
                    opacity="0.75"
                  />
                </g>
              )}
            </svg>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}
