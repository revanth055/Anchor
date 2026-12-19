import { useId } from "react";

/*
 * Anchor's wallpaper: silk ribbons in warm sand, apricot, terracotta and graphite, drawn as SVG.
 * Original artwork, no photos and no generated images. It is still: the glass above it does the moving.
 * Light and dark share the shapes and swap the colours.
 */

type Stops = [number, string, number?][];

interface Palette {
  base: [string, string];
  glowA: string;
  glowB: string;
  silk: Stops;
  silkTop: Stops;
  edgeHi: string;
  edgeHiAlpha: number;
  edgeLo: string;
  edgeLoAlpha: number;
  graphite: Stops;
  graphiteHi: string;
  graphiteHiAlpha: number;
  cream: string;
  creamAlpha: number;
  grain: number;
}

const LIGHT: Palette = {
  base: ["#f5efe7", "#e6dbcd"],
  glowA: "#ffd5ad",
  glowB: "#d8c3ad",
  silk: [[0, "#f7cba6"], [0.42, "#eb9467"], [0.68, "#c8643d"], [1, "#f1d6bd"]],
  silkTop: [[0, "#f9dcc2"], [0.55, "#f0a77c"], [1, "#f6e3d1"]],
  edgeHi: "#fff7ee",
  edgeHiAlpha: 0.8,
  edgeLo: "#6d3118",
  edgeLoAlpha: 0.22,
  graphite: [[0, "#4a4039"], [0.5, "#211c19"], [1, "#6e5d50"]],
  graphiteHi: "#f3e7da",
  graphiteHiAlpha: 0.5,
  cream: "#fffaf3",
  creamAlpha: 0.78,
  grain: 0.07,
};

const DARK: Palette = {
  base: ["#0c0a09", "#15100c"],
  glowA: "#3b2415",
  glowB: "#24160d",
  silk: [[0, "#4e1e0d"], [0.42, "#cf6230"], [0.64, "#f2a466"], [1, "#6a3119"]],
  silkTop: [[0, "#3a1a0d"], [0.55, "#a64d25"], [1, "#4a2616"]],
  edgeHi: "#ffd3a8",
  edgeHiAlpha: 0.55,
  edgeLo: "#000000",
  edgeLoAlpha: 0.55,
  graphite: [[0, "#2c241f"], [0.5, "#100d0b"], [1, "#4b3b31"]],
  graphiteHi: "#c8a688",
  graphiteHiAlpha: 0.28,
  cream: "#f0a96f",
  creamAlpha: 0.13,
  grain: 0.06,
};

const SILK_TOP = "M -120 760 C 220 560 520 940 860 700 C 1100 530 1400 380 1740 500";
const SILK_LOW = "M 1740 780 C 1420 680 1130 860 880 990 C 600 1130 240 900 -120 1080";
const SILK = `${SILK_TOP} L 1740 780 C 1420 680 1130 860 880 990 C 600 1130 240 900 -120 1080 Z`;
const RIBBON = "M 1040 -60 C 1150 120 1320 160 1460 120 C 1580 85 1660 20 1740 40 L 1740 170 C 1640 160 1560 240 1440 260 C 1260 290 1100 200 1000 -60 Z";
const GRAPHITE_TOP = "M 820 1120 C 980 900 1180 930 1330 800 C 1460 690 1560 600 1740 620";
const GRAPHITE = `${GRAPHITE_TOP} L 1740 760 C 1600 760 1500 860 1400 960 C 1290 1070 1100 1120 980 1160 Z`;
const CREAM = "M -120 180 C 260 60 600 330 1000 210 C 1300 120 1520 60 1740 150 L 1740 320 C 1500 250 1260 390 1000 400 C 640 420 300 280 -120 400 Z";

function Gradient({ id, stops, x2 = 1, y2 = 0 }: { id: string; stops: Stops; x2?: number; y2?: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
      {stops.map(([o, c, a]) => <stop key={o} offset={o} stopColor={c} stopOpacity={a ?? 1} />)}
    </linearGradient>
  );
}

export function Wallpaper({ theme }: { theme: "light" | "dark" }) {
  const p = theme === "dark" ? DARK : LIGHT;
  const u = useId().replace(/:/g, "");
  const id = (name: string) => `${u}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full"
      viewBox="0 0 1600 1000"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id("base")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={p.base[0]} />
          <stop offset="1" stopColor={p.base[1]} />
        </linearGradient>
        <radialGradient id={id("glowA")} cx="0.12" cy="0.06" r="0.6">
          <stop offset="0" stopColor={p.glowA} stopOpacity="0.95" />
          <stop offset="1" stopColor={p.glowA} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id("glowB")} cx="0.9" cy="0.95" r="0.5">
          <stop offset="0" stopColor={p.glowB} stopOpacity="0.9" />
          <stop offset="1" stopColor={p.glowB} stopOpacity="0" />
        </radialGradient>
        <Gradient id={id("silk")} stops={p.silk} />
        <Gradient id={id("silkTop")} stops={p.silkTop} />
        <Gradient id={id("graphite")} stops={p.graphite} x2={1} y2={0.4} />
        <filter id={id("soft")} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="26" />
        </filter>
        <filter id={id("softer")} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="40" />
        </filter>
        <filter id={id("graph")} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="18" />
        </filter>
        <filter id={id("line")} x="-10%" y="-30%" width="120%" height="160%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <filter id={id("shade")} x="-10%" y="-30%" width="120%" height="160%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
        <filter id={id("grain")} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch" />
          <feColorMatrix type="matrix" values={`0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${p.grain * 4} -${p.grain * 1.6}`} />
        </filter>
      </defs>

      <rect width="1600" height="1000" fill={url("base")} />
      <rect width="1600" height="1000" fill={url("glowA")} />
      <rect width="1600" height="1000" fill={url("glowB")} />

      <path d={CREAM} fill={p.cream} opacity={p.creamAlpha} filter={url("softer")} />
      <path d={RIBBON} fill={url("silkTop")} opacity={0.7} filter={url("softer")} />

      <path d={SILK} fill={url("silk")} filter={url("soft")} />
      <path d={SILK_LOW} fill="none" stroke={p.edgeLo} strokeWidth="18" opacity={p.edgeLoAlpha} filter={url("shade")} />
      <path d={SILK_TOP} fill="none" stroke={p.edgeHi} strokeWidth="9" opacity={p.edgeHiAlpha} filter={url("line")} />

      <path d={GRAPHITE} fill={url("graphite")} opacity="0.92" filter={url("graph")} />
      <path d={GRAPHITE_TOP} fill="none" stroke={p.graphiteHi} strokeWidth="6" opacity={p.graphiteHiAlpha} filter={url("line")} />

      <rect width="1600" height="1000" filter={url("grain")} />
    </svg>
  );
}
