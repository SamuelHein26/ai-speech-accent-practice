"use client";

import { useId, useState } from "react";
import type { AdminDailyPoint } from "./types";

function buildSmoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(
      2
    )}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export function MiniSparkline({
  values,
  stroke,
  fill,
}: {
  values: number[];
  stroke: string;
  fill: string;
}) {
  const gradId = useId();
  const width = 220;
  const height = 42;
  const safeValues = values.length >= 2 ? values : [0, 0];
  const maxVal = Math.max(...safeValues, 1);

  const coords = safeValues.map((v, idx) => ({
    x: (idx / (safeValues.length - 1)) * width,
    y: height - 4 - (v / maxVal) * (height - 12),
  }));

  const linePath = buildSmoothPath(coords);
  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className="h-10 w-full overflow-visible"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fill} stopOpacity="0.24" />
          <stop offset="100%" stopColor={fill} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function shortDayLabel(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const monthNames = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${monthNames[m] ?? parts[1]} ${d}`;
}

export function WebsiteActivityChart({
  data,
  mode,
}: {
  data: AdminDailyPoint[];
  mode: "traffic" | "practice";
}) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points =
    data.length > 0
      ? data
      : [{ date: "Today", monologues: 0, shadowings: 0, users: 0, page_views: 0 }];

  const series = points.map((p) =>
    mode === "traffic" ? p.page_views : p.monologues + p.shadowings
  );
  const rawMax = Math.max(...series, 4);
  const yMax = Math.ceil(rawMax / 4) * 4;
  const yTicks = [0, yMax * 0.25, yMax * 0.5, yMax * 0.75, yMax];

  const width = 640;
  const height = 240;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const strokeColor = mode === "traffic" ? "#fb6b6b" : "#4d9078";

  const coords = points.map((p, idx) => {
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
    const val = series[idx];
    const y = padTop + plotH - (val / yMax) * plotH;
    return { x, y, point: p, val };
  });

  const linePath = buildSmoothPath(coords);
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} ${(padTop + plotH).toFixed(
          2
        )} L ${coords[0].x.toFixed(2)} ${(padTop + plotH).toFixed(2)} Z`
      : "";

  const xLabelIndices =
    points.length <= 5
      ? points.map((_, i) => i)
      : [0, 3, 6, 9, 13].filter((i) => i < points.length);

  const active = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <div className="relative w-full">
      {active && (
        <div className="mb-2 flex flex-wrap items-center gap-3 rounded-xl border border-ui-border bg-ui-surface-muted/70 px-3 py-1.5 text-xs text-ui-text">
          <span className="font-semibold">{shortDayLabel(active.point.date)}</span>
          <span className="text-ui-accent">
            Page views: <strong>{active.point.page_views}</strong>
          </span>
          <span className="text-ui-sage">
            Monologues: <strong>{active.point.monologues}</strong>
          </span>
          <span className="text-ui-text">
            Shadowing: <strong>{active.point.shadowings}</strong>
          </span>
          <span className="text-ui-muted">
            Signups: <strong>{active.point.users}</strong>
          </span>
        </div>
      )}

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-60 w-full select-none"
        role="img"
        aria-label="14-day website and practice activity trend"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.26" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {yTicks.map((tick, idx) => {
          const y = padTop + plotH - (tick / yMax) * plotH;
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="currentColor"
                strokeOpacity="0.12"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-ui-muted text-[10px]"
              >
                {Math.round(tick)}
              </text>
            </g>
          );
        })}

        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        )}

        {active && (
          <>
            <line
              x1={active.x}
              y1={padTop}
              x2={active.x}
              y2={padTop + plotH}
              stroke={strokeColor}
              strokeOpacity="0.4"
              strokeDasharray="3 3"
            />
            <circle
              cx={active.x}
              cy={active.y}
              r="4.5"
              fill={strokeColor}
              stroke="#fff8f0"
              strokeWidth="2"
            />
          </>
        )}

        {coords.map((c, idx) => {
          const hitW = points.length > 1 ? plotW / (points.length - 1) : plotW;
          return (
            <rect
              key={c.point.date}
              x={c.x - hitW / 2}
              y={padTop}
              width={hitW}
              height={plotH}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}

        {xLabelIndices.map((idx) => {
          const c = coords[idx];
          return (
            <text
              key={c.point.date}
              x={c.x}
              y={height - 8}
              textAnchor="middle"
              className="fill-ui-muted text-[10px]"
            >
              {shortDayLabel(c.point.date)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

export function PracticeBreakdownDonut({
  monologues,
  shadowings,
}: {
  monologues: number;
  shadowings: number;
}) {
  const total = monologues + shadowings;
  const segments = [
    { label: "Monologues", count: monologues, color: "#fb6b6b", dotClass: "bg-brand-secondary" },
    { label: "Shadowing", count: shadowings, color: "#4d9078", dotClass: "bg-brand-sage" },
  ];

  const radius = 58;
  const strokeWidth = 18;
  const circumference = 2 * Math.PI * radius;

  let cumulative = 0;
  const arcs =
    total > 0
      ? segments
          .filter((s) => s.count > 0)
          .map((seg) => {
            const fraction = seg.count / total;
            const dash = Math.max(0, fraction * circumference - 3);
            const offset = -cumulative * circumference;
            cumulative += fraction;
            return { ...seg, dash, offset };
          })
      : [];

  return (
    <div className="flex flex-col items-center justify-between gap-6">
      <div className="relative flex h-44 w-44 items-center justify-center">
        <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            className="text-ui-surface-muted"
          />
          {arcs.map((arc) => (
            <circle
              key={arc.label}
              cx="80"
              cy="80"
              r={radius}
              fill="none"
              stroke={arc.color}
              strokeWidth={strokeWidth}
              strokeDasharray={`${arc.dash} ${circumference}`}
              strokeDashoffset={arc.offset}
              strokeLinecap="butt"
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-2xl font-bold tabular-nums text-ui-text">
            {total.toLocaleString()}
          </span>
          <span className="text-xs text-ui-muted">Practices</span>
        </div>
      </div>

      <ul className="w-full space-y-2.5 text-xs">
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.count / total) * 100) : 0;
          return (
            <li key={seg.label} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-ui-muted">
                <span className={`h-2.5 w-2.5 rounded-full ${seg.dotClass}`} />
                {seg.label}
              </span>
              <span className="tabular-nums text-ui-muted">
                <strong className="font-semibold text-ui-text">{seg.count}</strong>{" "}
                <span className="inline-block w-9 text-right">{pct}%</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
