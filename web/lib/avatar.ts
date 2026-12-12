/**
 * Generated avatars, drawn like the OX logo: one ink line, a little wobbly, the outline overshooting
 * where the pen started. Everything comes from the agent's avatar seed, so a face is the same on
 * every page and render (server or client). Bots are little creatures like the login page's crew
 * (a body, ears or an antenna, white eyes with pupils); people get a friendly face, in one of six skin
 * tones, with a haircut. Pure and dependency-free: `<Avatar>` turns the shapes into SVG.
 */

type AvatarKind = 'human' | 'bot';

/**
 * One path in a 40×40 box: stroked in ink, or filled. `tint` and `white` are filled and outlined in
 * ink; `ink`, `shine` (a white highlight) and `blush` (cheeks) are fills alone.
 */
export interface AvatarShape {
  d: string;
  fill?: 'tint' | 'ink' | 'white' | 'shine' | 'blush';
  /** A fill of its own (hair, skin), outlined in ink. */
  color?: string;
  /** Stroke width, when not the avatar's own. */
  width?: number;
  /** A stroke color of its own (accessories). */
  stroke?: string;
}

interface AvatarArt {
  /** Index into the --av-0 … --av-7 background tints. */
  tint: number;
  /** The head outline, stroked: open, overshooting its start. */
  outline: string;
  /** The same outline closed, filled with the tint under the line. */
  fill: string;
  /** The head's fill when it isn't the tint: a person's skin. */
  skin?: string;
  /** Drawn before the head, which overlaps them: ears, horns. */
  behind: AvatarShape[];
  shapes: AvatarShape[];
}

const TINTS = 8;

type Pt = [number, number];
type Rand = () => number;

/** FNV-1a into mulberry32: a small, stable PRNG per seed. */
function random(seed: string): Rand {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const n = (v: number) => String(Math.round(v * 100) / 100);
const jit = (r: Rand, amount: number) => (r() - 0.5) * 2 * amount;

/** A smooth path through `pts` (Catmull-Rom as cubic Béziers), closed or open. */
function smooth(pts: Pt[], closed: boolean): string {
  const at = (i: number): Pt => (closed ? pts[(i + pts.length) % pts.length]! : pts[Math.max(0, Math.min(pts.length - 1, i))]!);
  let d = `M${n(pts[0]![0])} ${n(pts[0]![1])}`;
  const segments = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segments; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${n(c1[0])} ${n(c1[1])} ${n(c2[0])} ${n(c2[1])} ${n(p2[0])} ${n(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}

/** A hand-drawn line: the middle drifts a little off straight. */
function line(r: Rand, x1: number, y1: number, x2: number, y2: number, wobble = 0.5): string {
  return `M${n(x1)} ${n(y1)}Q${n((x1 + x2) / 2 + jit(r, wobble))} ${n((y1 + y2) / 2 + jit(r, wobble))} ${n(x2)} ${n(y2)}`;
}

/**
 * Points round a superellipse (exponent 2 = ellipse, 4 = rounded square), radius jittered.
 * `overshoot` (radians) carries the pen past the start, like the logo's circle.
 */
function loop(r: Rand, cx: number, cy: number, rx: number, ry: number, opts: { power?: number; wobble?: number; count?: number; overshoot?: number; flare?: number } = {}): Pt[] {
  const { power = 2, wobble = 0.04, count = 10, overshoot = 0, flare = 0 } = opts;
  const start = r() * Math.PI * 2;
  const step = (Math.PI * 2) / count;
  const radius = Array.from({ length: count }, () => 1 + jit(r, wobble));
  const angles = radius.map((_, i) => i * step);
  // Past the start the pen runs a touch inside its first pass, as a hand would.
  if (overshoot) for (let a = 0; a < overshoot + step / 2; a += step) angles.push(Math.PI * 2 + Math.min(a, overshoot));
  const pts: Pt[] = [];
  angles.forEach((angle, i) => {
    const a = start + angle;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const k = radius[i % count]! * (i >= count ? 0.965 : 1);
    // Flare widens the bottom (or, below zero, the top): a pear or an egg.
    pts.push([cx + rx * k * (1 + flare * s) * Math.sign(c) * Math.abs(c) ** (2 / power), cy + ry * k * Math.sign(s) * Math.abs(s) ** (2 / power)]);
  });
  return pts;
}

const ring = (r: Rand, cx: number, cy: number, rad: number) => smooth(loop(r, cx, cy, rad, rad, { count: 6, wobble: 0.08 }), true);
const dot = (cx: number, cy: number, rad: number): AvatarShape => ({
  d: `M${n(cx - rad)} ${n(cy)}a${n(rad)} ${n(rad)} 0 1 0 ${n(rad * 2)} 0a${n(rad)} ${n(rad)} 0 1 0 ${n(-rad * 2)} 0`,
  fill: 'ink',
});

/** The outline, stroked with overshoot; the fill is the same path closed, so the tint sits inside the line. */
function outline(pts: Pt[], count: number): { stroke: string; fill: string } {
  return { stroke: smooth(pts, false), fill: smooth(pts.slice(0, count), true) };
}

/** A creature's body: its outline, and where the face and the things on top of it go. */
interface Body {
  outline: string;
  fill: string;
  /** Top of the head at x = 20, where antennas and ears attach. */
  top: number;
  eyeY: number;
  mouthY: number;
  /** Half the body's width at the eyes, which bounds the eyes and cheeks. */
  half: number;
}

const BOT_BODIES = ['blob', 'box', 'tall', 'wide', 'pear', 'egg', 'fluff', 'ghost', 'drop', 'tv'] as const;
const BOT_TOPS = ['none', 'none', 'antenna', 'twin', 'curl', 'sprout', 'tuft', 'bolt', 'cat', 'bear', 'bunny', 'horns', 'ball'] as const;
const BOT_SIDES = ['none', 'none', 'none', 'bolts', 'rings', 'arms'] as const;
const BOT_EYES = ['pair', 'pair', 'pair', 'big', 'odd', 'cyclops', 'three', 'sleepy', 'happy', 'dots'] as const;
const BOT_MOUTHS = ['smile', 'smile', 'grin', 'open', 'o', 'cat', 'flat', 'grille', 'fang', 'zigzag', 'none'] as const;

/** Ten body shapes, after the login crew: a blob, a robot box, a ghost, a puffball… */
function body(r: Rand, kind: (typeof BOT_BODIES)[number]): Body {
  const round = (cy: number, rx: number, ry: number, opts: Parameters<typeof loop>[5] = {}) => {
    const { stroke, fill } = outline(loop(r, 20, cy, rx, ry, { count: 12, overshoot: 0.5, ...opts }), 12);
    return { outline: stroke, fill };
  };
  switch (kind) {
    case 'blob':
      return { ...round(23.5, 14.5, 13.8, { power: 2.2, wobble: 0.035 }), top: 9.7, eyeY: 21.5, mouthY: 29, half: 14.5 };
    case 'box':
      return { ...round(23.5, 15, 12.5, { power: 5, wobble: 0.02 }), top: 11, eyeY: 21.5, mouthY: 29, half: 15 };
    case 'tall':
      return { ...round(22.5, 11.5, 15.5, { power: 3.2, wobble: 0.025 }), top: 7, eyeY: 19.5, mouthY: 27.5, half: 11.5 };
    case 'wide':
      return { ...round(25, 17, 10.5, { power: 4, wobble: 0.025 }), top: 14.5, eyeY: 23.5, mouthY: 30, half: 17 };
    case 'pear':
      return { ...round(23, 12.5, 14, { power: 2.4, flare: 0.22 }), top: 9, eyeY: 21, mouthY: 28.5, half: 12.5 };
    case 'egg':
      return { ...round(22.5, 13.5, 15, { power: 2.1, flare: -0.12 }), top: 7.5, eyeY: 20.5, mouthY: 28.5, half: 13 };
    case 'tv':
      return { ...round(23, 14, 14, { power: 6, wobble: 0.015 }), top: 9, eyeY: 21, mouthY: 29, half: 14 };
    case 'fluff': {
      // A puffball: the radius swells and dips all the way round.
      const count = 18;
      const start = r() * Math.PI * 2;
      const pts = Array.from({ length: count }, (_, i): Pt => {
        const a = start + (i / count) * Math.PI * 2;
        const k = (i % 2 ? 0.9 : 1) + jit(r, 0.025);
        return [20 + 14.5 * k * Math.cos(a), 23.5 + 14 * k * Math.sin(a)];
      });
      const d = smooth(pts, true);
      return { outline: d, fill: d, top: 10, eyeY: 22, mouthY: 29, half: 13.5 };
    }
    case 'ghost': {
      // A dome that ends in a wavy hem.
      const [left, right, hem] = [8.6 + jit(r, 0.4), 31.4 + jit(r, 0.4), 34.5];
      let d = smooth([[left, hem], [left, 20], [left + 2.6, 10.8], [20, 7 + jit(r, 0.4)], [right - 2.6, 10.8], [right, 20], [right, hem]], false);
      const waves = r() < 0.5 ? 3 : 4;
      const step = (right - left) / waves;
      for (let i = 1; i <= waves; i++) d += `Q${n(right - step * (i - 0.5))} ${n(hem - 3.4)} ${n(right - step * i)} ${n(hem)}`;
      d += 'Z';
      return { outline: d, fill: d, top: 7, eyeY: 18.5, mouthY: 25.5, half: 11.4 };
    }
    case 'drop': {
      const pts: Pt[] = [[20, 5.5], [24.5, 11.5], [30.5, 19], [32.4, 27.4], [27.6, 34.8], [20, 36.8], [12.4, 34.8], [7.6, 27.4], [9.5, 19], [15.5, 11.5]];
      const d = smooth(pts.map(([x, y], i) => (i ? [x + jit(r, 0.4), y + jit(r, 0.4)] : [x, y])), true);
      return { outline: d, fill: d, top: 5.5, eyeY: 22, mouthY: 29.5, half: 12 };
    }
  }
}

/** A filled shape in the body's tint, outlined in ink: ears, balls, horns. */
const tinted = (d: string): AvatarShape => ({ d, fill: 'tint' });

/** What sits on the head. Ears and horns go behind the body, so its outline crosses their base. */
function top(r: Rand, b: Body, behind: AvatarShape[], front: AvatarShape[]) {
  const t = b.top;
  const w = Math.min(b.half, 14);
  switch (pick(r, BOT_TOPS)) {
    case 'antenna':
      front.push({ d: line(r, 20, t + 0.4, 20 + jit(r, 1.2), t - 4, 0.4) }, tinted(ring(r, 20, t - 5.6, 1.8)));
      break;
    case 'twin':
      front.push({ d: line(r, 16, t + 1.4, 12.6, t - 3.4, 0.4) }, { d: line(r, 24, t + 1.4, 27.4, t - 3.4, 0.4) }, tinted(ring(r, 12, t - 4.8, 1.6)), tinted(ring(r, 28, t - 4.8, 1.6)));
      break;
    case 'curl':
      front.push({ d: `M16.4 ${n(t + 1)}Q17.4 ${n(t - 4)} 20.6 ${n(t - 2)}Q22.6 ${n(t - 5)} 25 ${n(t + 0.6)}` });
      break;
    case 'sprout':
      front.push({ d: line(r, 20, t + 0.4, 20, t - 3.6, 0.3) }, tinted(`M20 ${n(t - 3.4)}Q23 ${n(t - 8)} 27 ${n(t - 6)}Q24 ${n(t - 1.8)} 20 ${n(t - 3.4)}Z`));
      break;
    case 'tuft':
      front.push({ d: `M16.8 ${n(t + 1.2)}L16 ${n(t - 3)}M20 ${n(t + 0.4)}L20.2 ${n(t - 4.4)}M23.2 ${n(t + 1.2)}L24.2 ${n(t - 3)}` });
      break;
    case 'bolt':
      front.push({ d: `M18.6 ${n(t)}L21 ${n(t - 2.6)}L18.8 ${n(t - 3.2)}L21.4 ${n(t - 6.4)}` });
      break;
    case 'cat': {
      const x = 20 - w * 0.62;
      behind.push(tinted(`M${n(x - 3.4)} ${n(t + 7)}L${n(x - 3.2 + jit(r, 0.6))} ${n(t - 4.4)}L${n(x + 5)} ${n(t + 3)}Z`));
      behind.push(tinted(`M${n(40 - x + 3.4)} ${n(t + 7)}L${n(40 - x + 3.2 + jit(r, 0.6))} ${n(t - 4.4)}L${n(40 - x - 5)} ${n(t + 3)}Z`));
      break;
    }
    case 'bear':
      behind.push(tinted(ring(r, 20 - w * 0.66, t + 2.2, 4)), tinted(ring(r, 20 + w * 0.66, t + 2.2, 4)));
      break;
    case 'bunny': {
      const ear = (x: number, lean: number) => tinted(smooth([[x - 2.6, t + 4], [x - 3 + lean, t - 4], [x + lean, t - 9.4], [x + 3 + lean, t - 4], [x + 2.6, t + 4]], true));
      behind.push(ear(15, -1.4 + jit(r, 0.6)), ear(25, 1.4 + jit(r, 0.6)));
      break;
    }
    case 'horns':
      behind.push(
        tinted(`M${n(13.4)} ${n(t + 4)}Q${n(10.4)} ${n(t - 0.6)} ${n(11)} ${n(t - 4.6)}Q${n(14.6)} ${n(t - 1.4)} ${n(17.4)} ${n(t + 2)}Z`),
        tinted(`M${n(26.6)} ${n(t + 4)}Q${n(29.6)} ${n(t - 0.6)} ${n(29)} ${n(t - 4.6)}Q${n(25.4)} ${n(t - 1.4)} ${n(22.6)} ${n(t + 2)}Z`),
      );
      break;
    case 'ball':
      behind.push(tinted(ring(r, 20 + jit(r, 0.6), t - 1.4, 4.4)));
      break;
  }
  switch (pick(r, BOT_SIDES)) {
    case 'bolts':
      front.push({ d: line(r, 20 - b.half - 2.8, b.eyeY + 1, 20 - b.half + 0.2, b.eyeY + 1, 0.2) }, { d: line(r, 20 + b.half - 0.2, b.eyeY + 1, 20 + b.half + 2.8, b.eyeY + 1, 0.2) });
      break;
    case 'rings':
      behind.push(tinted(ring(r, 20 - b.half, b.eyeY + 1, 2.4)), tinted(ring(r, 20 + b.half, b.eyeY + 1, 2.4)));
      break;
    case 'arms': {
      const y = b.mouthY + 1;
      front.push({ d: smooth([[20 - b.half + 0.6, y - 1], [20 - b.half - 2.2, y + 0.6], [20 - b.half - 3, y + 3.2]], false) });
      front.push({ d: smooth([[20 + b.half - 0.6, y - 1], [20 + b.half + 2.2, y + 0.6], [20 + b.half + 3, y + 3.2]], false) });
      break;
    }
  }
}

/** Eyes like the crew's: white, inked round, both pupils glancing the same way. */
function eyes(r: Rand, b: Body, shapes: AvatarShape[]): [number, (typeof BOT_EYES)[number]] {
  const ey = b.eyeY;
  const look = r() * Math.PI * 2;
  const far = r() < 0.2 ? 0 : 0.4 + r() * 0.6;
  const eye = (x: number, y: number, rx: number, ry = rx * 1.1, sleepy = false) => {
    const pr = rx * 0.52;
    const reach = rx - pr - 0.35;
    const [px, py] = [x + Math.cos(look) * far * reach, y + (sleepy ? reach * 0.6 : Math.sin(look) * far * reach)];
    shapes.push({ d: smooth(loop(r, x, y, rx, ry, { count: 8, wobble: 0.03 }), true), fill: 'white', width: 1.5 });
    shapes.push(dot(px, py, pr), { ...dot(px + pr * 0.4, py - pr * 0.42, pr * 0.32), fill: 'shine' });
    // Half-shut: the lid, in the body's tint, comes down over the top of the eye.
    if (sleepy) shapes.push({ d: `M${n(x - rx - 0.2)} ${n(y + 0.3)}A${n(rx + 0.2)} ${n(ry + 0.2)} 0 0 1 ${n(x + rx + 0.2)} ${n(y + 0.3)}Z`, fill: 'tint', width: 1.5 });
  };
  const gap = Math.min(4.6 + r() * 2.2, b.half - 5.4);
  const kind = pick(r, BOT_EYES);
  switch (kind) {
    case 'pair':
      eye(20 - gap, ey, 3.3);
      eye(20 + gap, ey, 3.3);
      return [gap, kind];
    case 'big': {
      const g = Math.max(gap, 5);
      eye(20 - g, ey - 0.4, 4.1);
      eye(20 + g, ey - 0.4, 4.1);
      return [g, kind];
    }
    case 'odd': {
      const big = r() < 0.5 ? -1 : 1;
      eye(20 + big * gap, ey - 0.5, 4);
      eye(20 - big * gap, ey + 0.3, 2.7);
      return [gap, kind];
    }
    case 'cyclops':
      eye(20, ey - 0.4, 5, 5.3);
      return [4.5, kind];
    case 'three':
      eye(20 - 6.2, ey + 0.4, 2.6);
      eye(20, ey - 1.6, 2.9);
      eye(20 + 6.2, ey + 0.4, 2.6);
      return [6, kind];
    case 'sleepy':
      eye(20 - gap, ey, 3.4, 3.6, true);
      eye(20 + gap, ey, 3.4, 3.6, true);
      return [gap, kind];
    case 'happy': {
      const arc = (x: number) => ({ d: smooth([[x - 2.6, ey + 1], [x, ey - 1.6], [x + 2.6, ey + 1]], false) });
      shapes.push(arc(20 - gap), arc(20 + gap));
      return [gap, kind];
    }
    case 'dots':
      shapes.push(dot(20 - gap, ey, 1.9), dot(20 + gap, ey, 1.9), { ...dot(20 - gap + 0.7, ey - 0.7, 0.6), fill: 'shine' }, { ...dot(20 + gap + 0.7, ey - 0.7, 0.6), fill: 'shine' });
      return [gap, kind];
  }
}

function mouth(r: Rand, b: Body, shapes: AvatarShape[]) {
  const my = b.mouthY;
  switch (pick(r, BOT_MOUTHS)) {
    case 'smile':
      shapes.push({ d: smooth([[17.2, my - 0.6], [20, my + 1.6], [22.8, my - 0.6]], false) });
      break;
    case 'grin':
      shapes.push({ d: smooth([[15.2, my - 1], [20, my + 2.4], [24.8, my - 1]], false) });
      break;
    case 'open':
      shapes.push({ d: `M16.6 ${n(my - 0.8)}L23.4 ${n(my - 0.8)}C23.2 ${n(my + 3.8)} 16.8 ${n(my + 3.8)} 16.6 ${n(my - 0.8)}Z`, fill: 'ink' });
      shapes.push({ d: `M18.2 ${n(my + 2.1)}Q20 ${n(my + 0.7)} 21.8 ${n(my + 2.1)}`, fill: 'blush', width: 0 });
      break;
    case 'o':
      shapes.push({ d: smooth(loop(r, 20, my + 0.4, 1.4, 1.7, { count: 6, wobble: 0.05 }), true), fill: 'ink' });
      break;
    case 'cat':
      shapes.push({ d: `M17 ${n(my)}Q18.5 ${n(my + 1.6)} 20 ${n(my)}Q21.5 ${n(my + 1.6)} 23 ${n(my)}` });
      break;
    case 'flat':
      shapes.push({ d: line(r, 17, my + 0.4, 23, my + 0.4, 0.4) });
      break;
    case 'grille':
      shapes.push({ d: line(r, 15.8, my, 24.2, my, 0.2) }, { d: `M17.6 ${n(my - 1.4)}V${n(my + 1.4)}M20 ${n(my - 1.4)}V${n(my + 1.4)}M22.4 ${n(my - 1.4)}V${n(my + 1.4)}`, width: 1.4 });
      break;
    case 'fang': {
      const side = r() < 0.5 ? 17.8 : 22.2;
      shapes.push({ d: smooth([[15.8, my - 0.8], [20, my + 1.8], [24.2, my - 0.8]], false) });
      shapes.push({ d: `M${n(side - 1)} ${n(my + 0.8)}L${n(side)} ${n(my + 3)}L${n(side + 1)} ${n(my + 1.2)}`, fill: 'white', width: 1.2 });
      break;
    }
    case 'zigzag':
      shapes.push({ d: `M15.6 ${n(my)}L17.8 ${n(my - 1.3)}L20 ${n(my + 0.3)}L22.2 ${n(my - 1.3)}L24.4 ${n(my)}`, width: 1.6 });
      break;
  }
}

/**
 * Bots are little creatures, like the crew on the login page: a body (blob, box, ghost, puffball…),
 * maybe ears or an antenna, white eyes with pupils, a mouth, sometimes cheeks.
 */
function bot(r: Rand): { outline: string; fill: string; behind: AvatarShape[]; shapes: AvatarShape[]; g: G } {
  const b = body(r, pick(r, BOT_BODIES));
  const behind: AvatarShape[] = [];
  const shapes: AvatarShape[] = [];
  top(r, b, behind, shapes);
  const [gap, kind] = eyes(r, b, shapes);
  mouth(r, b, shapes);
  if (r() < 0.5) {
    const x = Math.min(gap + 4, b.half - 3);
    const cheek = (cx: number): AvatarShape => ({ d: smooth(loop(r, cx, b.eyeY + 4.4, 2.3, 1.3, { count: 6, wobble: 0 }), true), fill: 'blush' });
    // Under the eyes and mouth.
    shapes.unshift(cheek(20 - x), cheek(20 + x));
  }
  const g = { ey: b.eyeY, lx: 20 - gap, rx: 20 + gap, er: ER[kind] ?? 3.3, top: b.top, my: b.mouthY, half: b.half, one: kind === 'cyclops' };
  return { outline: b.outline, fill: b.fill, behind, shapes, g };
}

const SKINS = ['#fde4d0', '#f8d5b8', '#efc29c', '#dca77c', '#bd855b', '#8f5d3d'] as const;
/** Mostly natural hair colors, now and then a dyed one. */
const HAIR_COLORS = ['#2d2421', '#2d2421', '#5b3a28', '#5b3a28', '#8b5a34', '#d8a64c', '#b8562e', '#bfb9b1', '#e48fae', '#7fa6e0', '#9b86e0'] as const;
const HUMAN_HAIR = ['short', 'short', 'part', 'bangs', 'spiky', 'long', 'long', 'bob', 'bun', 'pigtails', 'curly', 'curly', 'buzz', 'beanie'] as const;
const HUMAN_EYES = ['dots', 'dots', 'dots', 'shiny', 'shiny', 'happy', 'wink', 'lashes'] as const;
const HUMAN_MOUTHS = ['smile', 'smile', 'small', 'open', 'open', 'grin', 'cat', 'tongue', 'o'] as const;
const HUMAN_EXTRAS = ['none', 'none', 'none', 'glasses', 'glasses', 'bow', 'flower', 'freckles', 'earrings'] as const;

/** The head sits at (20, 21); the hair line runs round its top. */
const [HX, HY, HRX, HRY] = [20, 21, 13.2, 14.2];

/** Hair over the top of the head, from temple to temple; `edge` is the fringe, right to left. */
function cap(edge: string, lift = 0): string {
  return `M6.4 ${n(22 - lift)}C5.6 ${n(1.6 - lift)} 34.4 ${n(1.6 - lift)} 33.6 ${n(22 - lift)}${edge}Z`;
}

function hair(r: Rand, color: string, behind: AvatarShape[], front: AvatarShape[]) {
  const c = (d: string): AvatarShape => ({ d, color });
  const fringe = () => `Q31.6 ${n(13.6 + jit(r, 0.6))} 26 ${n(12.6 + jit(r, 0.5))}Q22 ${n(15.4 + jit(r, 0.5))} 17 ${n(13 + jit(r, 0.5))}Q10.6 ${n(13.4 + jit(r, 0.5))} 6.4 22`;
  switch (pick(r, HUMAN_HAIR)) {
    case 'short':
      front.push(c(cap(fringe())));
      break;
    case 'part': {
      // Swept to one side: the fringe dips low on one temple.
      const left = r() < 0.5;
      front.push(c(cap(left ? 'Q30 12.4 21 12.2Q13 13.4 6.4 22' : 'Q29 15 22 13.2Q12 11.6 6.4 22')));
      break;
    }
    case 'bangs':
      front.push(c(cap('Q33.2 16 31.4 15.6L8.6 15.6Q6.8 16 6.4 22')));
      break;
    case 'spiky':
      front.push(c(cap(fringe(), 0)), c('M10 9.4L9.2 3.6L14.2 6.6L16.8 1.8L20.4 5.6L24 1.6L25.8 6.4L30.8 3.8L30 9.4Z'));
      break;
    case 'long':
      behind.push(c(smooth([[6.2, 20], [5.6, 30], [6.8, 36.6], [20, 37.4], [33.2, 36.6], [34.4, 30], [33.8, 20], [20, 6]], true)));
      front.push(c(cap(r() < 0.5 ? fringe() : 'Q29 13.4 21.2 9.6Q20 9 18.8 9.6Q11 13.4 6.4 22')));
      break;
    case 'bob':
      behind.push(c(smooth([[6, 19], [5.4, 27], [7.6, 31.6], [20, 30], [32.4, 31.6], [34.6, 27], [34, 19], [20, 6]], true)));
      front.push(c(cap('Q33 16.2 31 15.8Q20 17.4 9 15.8Q7 16.2 6.4 22')));
      break;
    case 'bun':
      behind.push(c(ring(r, 20 + jit(r, 1.5), 4.4, 4.2)));
      front.push(c(cap(fringe())));
      break;
    case 'pigtails':
      behind.push(c(ring(r, 5.4, 15, 4)), c(ring(r, 34.6, 15, 4)));
      front.push(c(cap('Q31 13.6 21.6 10Q20 9.4 18.4 10Q9 13.6 6.4 22')));
      break;
    case 'curly': {
      // A cloud of curls round the top, puffing out past the head.
      const count = 14;
      const pts = Array.from({ length: count }, (_, i): Pt => {
        const a = Math.PI * (1.02 + (i / (count - 1)) * 0.96);
        const k = (i % 2 ? 0.94 : 1.04) + jit(r, 0.02);
        return [HX + 16 * k * Math.cos(a), HY - 1 + 16.6 * k * Math.sin(a)];
      });
      behind.push(c(`${smooth(pts, false)}L33 30L7 30Z`));
      front.push(c(`M6.6 19.6Q8.6 13.6 12.6 15.2Q14.8 11.2 19 13.2Q22 10.4 26 13Q30.4 12.2 33.4 19.6Q34 9 20 6.4Q6 9 6.6 19.6Z`));
      break;
    }
    case 'buzz':
      front.push({ ...c(cap('Q30 12.6 20 11.8Q10 12.6 6.4 22', -0.6)), width: 1.4 });
      break;
    case 'beanie':
      // A woolly hat in the avatar's tint, with a pompom.
      front.push(c(cap(fringe())));
      front.push(
        { d: ring(r, 20, 3.4, 2.6), fill: 'tint' },
        { d: 'M7 13.4C6.6 1.8 33.4 1.8 33 13.4Z', fill: 'tint' },
        { d: 'M6.6 12.8Q20 10.6 33.4 12.8L33.6 17Q20 14.8 6.4 17Z', fill: 'tint' },
      );
      break;
  }
}

function human(r: Rand): { outline: string; shapes: AvatarShape[]; fill: string; behind: AvatarShape[]; skin: string; g: G } {
  const skin = pick(r, SKINS);
  const hairColor = pick(r, HAIR_COLORS);
  const face = outline(loop(r, HX, HY, HRX, HRY, { power: 2.1, wobble: 0.02, count: 10, overshoot: 0.45 }), 10);
  const behind: AvatarShape[] = [];
  const shapes: AvatarShape[] = [];
  // Ears peek out at the sides.
  behind.push({ d: ring(r, 6.9, 22.6, 2.5), color: skin }, { d: ring(r, 33.1, 22.6, 2.5), color: skin });
  if (r() < 0.65) shapes.push({ d: smooth(loop(r, 11.6, 25.6, 2.3, 1.4, { count: 6, wobble: 0 }), true), fill: 'blush' }, { d: smooth(loop(r, 28.4, 25.6, 2.3, 1.4, { count: 6, wobble: 0 }), true), fill: 'blush' });
  hair(r, hairColor, behind, shapes);

  const [ey, lx, rx] = [21.4, 14.6, 25.4];
  const shiny = (x: number, rad = 1.75) => [dot(x, ey, rad), { ...dot(x + 0.6, ey - 0.6, 0.55), fill: 'shine' as const }];
  const happy = (x: number) => ({ d: smooth([[x - 2.2, ey + 0.8], [x, ey - 1.3], [x + 2.2, ey + 0.8]], false), width: 1.7 });
  const eyes = pick(r, HUMAN_EYES);
  switch (eyes) {
    case 'dots':
      shapes.push(...shiny(lx), ...shiny(rx));
      break;
    case 'shiny':
      for (const x of [lx, rx]) shapes.push({ d: smooth(loop(r, x, ey, 2.7, 3, { count: 8, wobble: 0.03 }), true), fill: 'white', width: 1.4 }, dot(x, ey + 0.3, 1.6), { ...dot(x + 0.6, ey - 0.4, 0.5), fill: 'shine' });
      break;
    case 'happy':
      shapes.push(happy(lx), happy(rx));
      break;
    case 'wink':
      shapes.push(...shiny(lx), happy(rx));
      break;
    case 'lashes':
      shapes.push(...shiny(lx), ...shiny(rx), { d: `M${n(lx - 1.6)} ${n(ey - 1.4)}L${n(lx - 2.8)} ${n(ey - 2.6)}M${n(rx + 1.6)} ${n(ey - 1.4)}L${n(rx + 2.8)} ${n(ey - 2.6)}`, width: 1.3 });
      break;
  }
  if (eyes !== 'happy' && r() < 0.35) {
    const by = ey - 3.8;
    shapes.push({ d: `${line(r, lx - 1.8, by + 0.3, lx + 1.6, by - 0.3, 0.3)}${line(r, rx - 1.6, by - 0.3, rx + 1.8, by + 0.3, 0.3)}`, width: 1.4 });
  }

  const my = 27.4;
  switch (pick(r, HUMAN_MOUTHS)) {
    case 'smile':
      shapes.push({ d: smooth([[16.4, my - 0.8], [20, my + 1.8], [23.6, my - 0.8]], false) });
      break;
    case 'small':
      shapes.push({ d: smooth([[18, my - 0.2], [20, my + 1.2], [22, my - 0.2]], false) });
      break;
    case 'open':
      shapes.push({ d: `M16.4 ${n(my - 0.8)}L23.6 ${n(my - 0.8)}C23.4 ${n(my + 4)} 16.6 ${n(my + 4)} 16.4 ${n(my - 0.8)}Z`, fill: 'ink' });
      shapes.push({ d: `M18 ${n(my + 2.2)}Q20 ${n(my + 0.8)} 22 ${n(my + 2.2)}`, fill: 'blush', width: 0 });
      break;
    case 'grin':
      shapes.push({ d: `M15.8 ${n(my - 1)}L24.2 ${n(my - 1)}C24 ${n(my + 3.8)} 16 ${n(my + 3.8)} 15.8 ${n(my - 1)}Z`, fill: 'white', width: 1.6 });
      break;
    case 'cat':
      shapes.push({ d: `M17 ${n(my)}Q18.5 ${n(my + 1.6)} 20 ${n(my)}Q21.5 ${n(my + 1.6)} 23 ${n(my)}` });
      break;
    case 'tongue':
      shapes.push({ d: `M18.6 ${n(my + 0.6)}Q18.8 ${n(my + 3.6)} 20.6 ${n(my + 3.4)}Q22 ${n(my + 3)} 21.8 ${n(my + 0.6)}`, color: '#ef8f9f', width: 1.4 });
      shapes.push({ d: smooth([[16.4, my - 0.8], [20, my + 1.2], [23.6, my - 0.8]], false) });
      break;
    case 'o':
      shapes.push({ d: smooth(loop(r, 20, my + 0.6, 1.5, 1.8, { count: 6, wobble: 0.05 }), true), fill: 'ink' });
      break;
  }

  switch (pick(r, HUMAN_EXTRAS)) {
    case 'glasses':
      shapes.push({ d: ring(r, lx, ey, 3.9), width: 1.5 }, { d: ring(r, rx, ey, 3.9), width: 1.5 }, { d: line(r, lx + 3.9, ey, rx - 3.9, ey, 0.2), width: 1.5 });
      break;
    case 'bow': {
      const [x, y] = r() < 0.5 ? [9.6, 9.4] : [30.4, 9.4];
      shapes.push({ d: `M${n(x)} ${n(y)}L${n(x - 4)} ${n(y - 2.6)}L${n(x - 4)} ${n(y + 2.6)}ZM${n(x)} ${n(y)}L${n(x + 4)} ${n(y - 2.6)}L${n(x + 4)} ${n(y + 2.6)}Z`, fill: 'tint', width: 1.5 }, dot(x, y, 1.1));
      break;
    }
    case 'flower': {
      const [x, y] = r() < 0.5 ? [9.4, 10.2] : [30.6, 10.2];
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
        shapes.push({ d: smooth(loop(r, x + Math.cos(a) * 2, y + Math.sin(a) * 2, 1.5, 1.5, { count: 6, wobble: 0 }), true), fill: 'tint', width: 1.2 });
      }
      shapes.push({ ...dot(x, y, 1.1), color: '#f1c84b', width: 1 });
      break;
    }
    case 'freckles':
      shapes.push(dot(11, 23.6, 0.5), dot(12.6, 24.4, 0.5), dot(11.4, 25.2, 0.5), dot(29, 23.6, 0.5), dot(27.4, 24.4, 0.5), dot(28.6, 25.2, 0.5));
      break;
    case 'earrings':
      shapes.push({ ...dot(6.6, 26.4, 1.1), color: '#f1c84b', width: 1 }, { ...dot(33.4, 26.4, 1.1), color: '#f1c84b', width: 1 });
      break;
  }
  return { outline: face.stroke, fill: face.fill, behind, shapes, skin, g: HUMAN_G };
}

/** A random seed (8 url-safe characters), for offering new faces to pick from. Works in the browser and on the server. */
export function randomSeed(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  const seed = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
  if (Math.random() >= 0.3) return seed;
  const any = <T>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;
  const acc = any(Object.keys(ACCESSORIES));
  const { types, colors } = ACCESSORIES[acc]!;
  return `${seed}.${acc}-${any(types)}${colors.length ? `-${any(colors)}` : ''}`;
}

/** The avatar for a seed: the same seed always draws the same face. */
export function avatarArt(seed: string, kind: AvatarKind): AvatarArt {
  const dot = seed.indexOf('.');
  const r = random(`${kind}:${dot < 0 ? seed : seed.slice(0, dot)}`);
  const tint = Math.floor(r() * TINTS);
  const { g, ...drawn } = kind === 'human' ? human(r) : bot(r);
  const a = dot < 0 ? null : parseAccessory(seed.slice(dot + 1));
  if (a) drawn.shapes.push(...ACC[a.acc]!.types[a.type]!(g, a.acc === 'sunglasses' ? INK : PAL[a.color]!).map(toShape));
  return { tint, ...drawn };
}

// Accessories: a seed may end in `.<acc>-<type>-<color>` (sunglasses take no color). Only the part
// before the first "." is hashed, so the face underneath never changes. Shapes use no randomness.
const ER: Record<string, number> = { pair: 3.3, big: 4.1, cyclops: 5, odd: 4, three: 2.6, sleepy: 3.4 };
const HUMAN_G: G = { ey: 21.4, lx: 14.6, rx: 25.4, er: 3, top: 5.5, my: 27.4, half: 13.2, one: false };
const INK = '#17161c', W = '#fff';
type S = { d: string; fill?: string; width?: number; stroke?: string };
type G = { ey: number; lx: number; rx: number; er: number; top: number; my: number; half: number; one: boolean };
const P = (s: TemplateStringsArray, ...v: number[]) => s.reduce((a, x, i) => a + x + (i < v.length ? n(v[i]!) : ''), '');
const circle = (cx: number, cy: number, r: number) => P`M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const rrect = (x: number, y: number, w: number, h: number, r: number) => P`M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;
const heart = (x: number, y: number, s: number) => P`M${x} ${y + s}C${x - s * 2.2} ${y - s * 0.2} ${x - s} ${y - s * 1.6} ${x} ${y - s * 0.5}C${x + s} ${y - s * 1.6} ${x + s * 2.2} ${y - s * 0.2} ${x} ${y + s}Z`;
const xsOf = (g: G) => (g.one ? [20] : [g.lx, g.rx]);
const lensW = (g: G) => (g.one ? 6.5 : Math.min(4.3, g.rx - 20 - 0.6));
const on = (c: string) => (c === INK ? '#d8584a' : INK); // contrasting trim
const PAL: Record<string, string> = { ink: INK, red: '#d8584a', orange: '#f0954a', gold: '#f6c85f', green: '#6fbf8a', blue: '#7fa6e0', purple: '#9b86e0', pink: '#f29bb8',
  brown: '#8b5a34', gray: '#9aa0a6', silver: '#cfd4da', white: W, ginger: '#c4622d', blonde: '#e8c26a', bronze: '#c07a45', rose: '#e8a99a', cream: '#efe4c8', dark: '#4a2e1c' };

type Acc = { colors: string[]; types: Record<string, (g: G, c: string) => S[]> };
const ACC: Record<string, Acc> = {
  glasses: { colors: ['ink', 'red', 'blue', 'gold', 'green', 'purple', 'pink', 'brown'], types: {
    round: (g, c) => { const r = g.er + 1;
      if (g.one) return [{ d: circle(20, g.ey, r + 0.6), width: 1.6, stroke: c }, { d: P`M${20 - r - 0.6} ${g.ey}H${20 - g.half + 0.5}M${20 + r + 0.6} ${g.ey}H${20 + g.half - 0.5}`, width: 1.4, stroke: c }];
      return [{ d: circle(g.lx, g.ey, r), width: 1.6, stroke: c }, { d: circle(g.rx, g.ey, r), width: 1.6, stroke: c }, { d: P`M${g.lx + r} ${g.ey - 0.6}Q20 ${g.ey - 2.2} ${g.rx - r} ${g.ey - 0.6}`, width: 1.4, stroke: c }]; },
    square: (g, c) => { const w = g.one ? g.er + 2 : g.er + 1, xs = xsOf(g);
      return [...xs.map((x) => ({ d: rrect(x - w, g.ey - w + 0.4, 2 * w, 2 * w - 0.8, 1.2), width: 1.7, stroke: c })), { d: g.one ? P`M${20 - w} ${g.ey}H${20 - g.half + 0.5}M${20 + w} ${g.ey}H${20 + g.half - 0.5}` : P`M${g.lx + w} ${g.ey - 0.8}H${g.rx - w}`, width: 1.4, stroke: c }]; },
    cateye: (g, c) => { const r = g.er + 1, xs = xsOf(g);
      return [...xs.map((x) => { const o = g.one ? 1 : Math.sign(x - 20); const a = x - o * (r + 1.8), b = x + o * (r + 1.8);
        return { d: P`M${a} ${g.ey - r * 0.5}Q${x} ${g.ey - r - 0.8} ${b} ${g.ey - r - 0.9}Q${x + o * r * 0.9} ${g.ey + r + 0.6} ${x} ${g.ey + r * 0.9}Q${x - o * r} ${g.ey + r * 0.8} ${a} ${g.ey - r * 0.5}Z`, width: 1.7, stroke: c }; }),
        ...(g.one ? [] : [{ d: P`M${g.lx + r * 0.8} ${g.ey - 1}Q20 ${g.ey - 2} ${g.rx - r * 0.8} ${g.ey - 1}`, width: 1.4, stroke: c }])]; },
    halfrim: (g, c) => { const r = g.er + 1, xs = xsOf(g);
      return [...xs.map((x) => ({ d: P`M${x - r - 0.4} ${g.ey - 0.2}Q${x} ${g.ey - r - 1.4} ${x + r + 0.4} ${g.ey - 0.2}`, width: 2.4, stroke: c })), ...xs.map((x) => ({ d: P`M${x - r} ${g.ey + 0.4}Q${x} ${g.ey + r + 1.2} ${x + r} ${g.ey + 0.4}`, width: 0.7, stroke: c })),
        ...(g.one ? [] : [{ d: P`M${g.lx + r} ${g.ey - 1.2}H${g.rx - r}`, width: 1.4, stroke: c }])]; },
  } },
  sunglasses: { colors: [], // lenses are always ink
    types: {
    classic: (g, c) => { const w = lensW(g), xs = xsOf(g);
      return [{ d: P`M${xs[0]! - w - 2.5} ${g.ey - 2}H${xs[xs.length - 1]! + w + 2.5}`, width: 1.6 }, ...xs.flatMap((x) => [{ d: P`M${x - w} ${g.ey - 2.6}H${x + w}Q${x + w + 0.2} ${g.ey + 3.4} ${x} ${g.ey + 3.4}Q${x - w - 0.2} ${g.ey + 3.4} ${x - w} ${g.ey - 2.6}Z`, fill: c }, { d: P`M${x - w * 0.55} ${g.ey - 1}l1.6 0`, width: 1.1, stroke: W }])]; },
    aviator: (g, c) => { const w = lensW(g) + 0.3, xs = xsOf(g);
      return [{ d: P`M${xs[0]!} ${g.ey - 2.8}H${xs[xs.length - 1]!}`, width: 1.2 }, ...xs.flatMap((x) => { const o = g.one ? 0 : Math.sign(x - 20) * 0.8;
        return [{ d: P`M${x - w} ${g.ey - 2.6}H${x + w}Q${x + w + 0.6 + o} ${g.ey + 4.6} ${x + o} ${g.ey + 4.2}Q${x - w - 0.4 + o} ${g.ey + 3.8} ${x - w} ${g.ey - 2.6}Z`, fill: c, width: 1.2 }, { d: P`M${x - w * 0.5} ${g.ey - 1}l1.4 0`, width: 1, stroke: W }]; })]; },
    round: (g, c) => { const r = g.er + 1.3;
      return [...(g.one ? [] : [{ d: P`M${g.lx + r} ${g.ey - 0.6}Q20 ${g.ey - 2.2} ${g.rx - r} ${g.ey - 0.6}`, width: 1.4 }]), ...xsOf(g).flatMap((x) => [{ d: circle(x, g.ey, r), fill: c, width: 1.5 }, { d: P`M${x - r * 0.5} ${g.ey - r * 0.3}q0.6 -0.9 1.6 -1`, width: 1, stroke: W }])]; },
    shield: (g, c) => { const s = g.half - 0.8;
      return [{ d: P`M${20 - s} ${g.ey - 3}H${20 + s}Q${20 + s} ${g.ey + 3.6} ${20 + s - 3.5} ${g.ey + 3.6}Q${21.5} ${g.ey + 3.6} 20 ${g.ey + 1.6}Q${18.5} ${g.ey + 3.6} ${20 - s + 3.5} ${g.ey + 3.6}Q${20 - s} ${g.ey + 3.6} ${20 - s} ${g.ey - 3}Z`, fill: c, width: 1.5 }, { d: P`M${20 - s + 2} ${g.ey - 1.4}l2.2 0M${20 - s + 2.2} ${g.ey + 0.4}l1 0`, width: 1, stroke: W }]; },
    heart: (g, c) => [...(g.one ? [] : [{ d: P`M${g.lx + 3} ${g.ey - 1.4}H${g.rx - 3}`, width: 1.3 }]), ...xsOf(g).map((x) => ({ d: heart(x, g.ey + 0.6, g.one ? 3.6 : 2.9), fill: c, width: 1.4 }))],
  } },
  monocle: { colors: ['gold', 'silver', 'bronze', 'rose', 'ink', 'red'], types: {
    chain: (g, c) => { const x = g.one ? 20 : g.rx, r = g.er + 1.4;
      return [{ d: circle(x, g.ey, r), width: 1.9, stroke: c }, { d: P`M${x + r * 0.7} ${g.ey + r * 0.7}C${x + r + 2.5} ${g.ey + 7} ${x + 2} ${g.my + 4} ${x + 4.5} ${Math.max(g.my + 9, 37)}`, width: 1, stroke: c }, { d: P`M${x - r * 0.45} ${g.ey - r * 0.3}q1 -1.3 2.4 -1.5`, width: 1, stroke: W }]; },
    plain: (g, c) => { const x = g.one ? 20 : g.rx, r = g.er + 1.4; return [{ d: circle(x, g.ey, r), width: 1.9, stroke: c }, { d: P`M${x - r * 0.45} ${g.ey - r * 0.3}q1 -1.3 2.4 -1.5`, width: 1, stroke: W }]; },
    square: (g, c) => { const x = g.one ? 20 : g.rx, r = g.er + 1.3;
      return [{ d: rrect(x - r, g.ey - r, 2 * r, 2 * r, 1.4), width: 1.9, stroke: c }, { d: P`M${x + r} ${g.ey + r - 1}C${x + r + 2.5} ${g.ey + 7} ${x + 2} ${g.my + 4} ${x + 4.5} ${Math.max(g.my + 9, 37)}`, width: 1, stroke: c }]; },
  } },
  eyepatch: { colors: ['ink', 'red', 'purple', 'blue', 'green', 'brown'], types: {
    classic: (g, c) => { const x = g.one ? 20 : g.lx; return [{ d: P`M${20 - g.half + 0.8} ${g.ey - 1}L${20 + g.half - 1.5} ${g.ey - 7.5}`, width: 1.5 }, { d: P`M${x - g.er - 1} ${g.ey - g.er}H${x + g.er + 1}Q${x + g.er + 1} ${g.ey + g.er + 1.2} ${x} ${g.ey + g.er + 1.2}Q${x - g.er - 1} ${g.ey + g.er + 1.2} ${x - g.er - 1} ${g.ey - g.er}Z`, fill: c }]; },
    round: (g, c) => { const x = g.one ? 20 : g.lx; return [{ d: P`M${20 - g.half + 0.8} ${g.ey - 4}H${20 + g.half - 0.8}`, width: 1.5 }, { d: circle(x, g.ey, g.er + 1.3), fill: c }, { d: circle(x, g.ey, 0.9), fill: W, stroke: 'none' }]; },
    heart: (g, c) => { const x = g.one ? 20 : g.lx; return [{ d: P`M${20 - g.half + 0.8} ${g.ey - 1}L${20 + g.half - 1.5} ${g.ey - 7.5}`, width: 1.5 }, { d: heart(x, g.ey + 0.8, g.er + 0.6), fill: c }]; },
  } },
  hat: { colors: ['ink', 'red', 'blue', 'green', 'purple', 'brown', 'gray', 'gold'], types: {
    top: (g, c) => { const b = g.top + 1.6, h = Math.min(10, b - 0.8); return [{ d: P`M14.5 ${b}L15 ${b - h}H25L25.5 ${b}Z`, fill: c }, { d: P`M15 ${b - 2.4}H25`, width: 1.6, stroke: on(c) }, { d: P`M10.5 ${b + 0.3}Q20 ${b - 1.2} 29.5 ${b + 0.3}`, width: 2.6 }]; },
    bowler: (g, c) => { const b = g.top + 1.8; return [{ d: P`M13.5 ${b}C13.5 ${b - 9} 26.5 ${b - 9} 26.5 ${b}Z`, fill: c }, { d: P`M14 ${b - 2}Q20 ${b - 3} 26 ${b - 2}`, width: 1.4, stroke: on(c) }, { d: P`M10.5 ${b + 0.6}Q20 ${b - 1.4} 29.5 ${b + 0.6}`, width: 2.4 }]; },
    fedora: (g, c) => { const b = g.top + 1.8; return [{ d: P`M14 ${b}L15 ${b - 7}Q17.5 ${b - 8.5} 20 ${b - 6.5}Q22.5 ${b - 8.5} 25 ${b - 7}L26 ${b}Z`, fill: c }, { d: P`M14.4 ${b - 2.2}H25.6`, width: 1.6, stroke: on(c) }, { d: P`M8.5 ${b + 1.2}Q12 ${b - 1} 20 ${b - 0.6}Q28 ${b - 1} 31.5 ${b - 1.4}`, width: 2.4 }]; },
    cowboy: (g, c) => { const b = g.top + 1.8; return [{ d: P`M14.5 ${b}L15 ${b - 6.5}Q17 ${b - 8.5} 20 ${b - 6}Q23 ${b - 8.5} 25 ${b - 6.5}L25.5 ${b}Z`, fill: c }, { d: P`M7 ${b - 3.5}Q9 ${b + 1.8} 20 ${b + 0.8}Q31 ${b + 1.8} 33 ${b - 3.5}`, width: 2.4 }, { d: P`M15 ${b - 1.6}H25`, width: 1.3, stroke: on(c) }]; },
    cap: (g, c) => { const b = g.top + 2.4, w = Math.min(g.half, 12); return [{ d: P`M${20 - w} ${b}C${20 - w} ${b - 10} ${20 + w} ${b - 10} ${20 + w} ${b}Z`, fill: c }, { d: P`M${20 + w - 3} ${b}Q${20 + w + 4} ${b - 1.5} ${20 + w + 6.5} ${b + 0.8}Q${20 + w + 2} ${b + 2} ${20 + w - 3} ${b}Z`, fill: c, width: 1.6 }, { d: P`M20 ${b - 7.5}V${b - 1}`, width: 1, stroke: on(c) }, { d: circle(20, b - 7.9, 0.9), fill: on(c), stroke: 'none' }]; },
    beret: (g, c) => { const b = g.top + 2.2; return [{ d: P`M11.5 ${b}Q10 ${b - 6} 18 ${b - 6.5}Q28.5 ${b - 7} 29 ${b - 1.5}Q29 ${b + 0.6} 26 ${b}Q20 ${b - 1} 11.5 ${b}Z`, fill: c }, { d: P`M19.5 ${b - 6.5}l0.6 -2`, width: 1.8 }]; },
    wizard: (g, c) => { const b = g.top + 1.8, a = Math.max(-3, b - 15); return [{ d: P`M14 ${b}L19 ${a + 4}Q22 ${a - 1} 26.5 ${a + 1}Q23 ${a + 3} 23 ${a + 6}L26 ${b}Z`, fill: c }, { d: P`M9.5 ${b + 0.6}Q20 ${b - 1.6} 30.5 ${b + 0.6}`, width: 2.4 }, { d: P`M18.5 ${b - 4}l0 -2M17.5 ${b - 5}l2 0M22.5 ${b - 8}l0 -1.6M21.7 ${b - 8.8}l1.6 0`, width: 0.9, stroke: c === '#f6c85f' ? W : '#f6c85f' }]; },
  } },
  partyhat: { colors: ['purple', 'red', 'blue', 'green', 'pink', 'gold', 'orange', 'ink'], types: {
    striped: (g, c) => { const b = g.top + 2, a = Math.max(2.2, b - 11); return [{ d: P`M14 ${b}L21.5 ${a}L26.5 ${b - 0.6}Q20 ${b + 1} 14 ${b}Z`, fill: c }, { d: P`M16.5 ${b - 3.4}L24.2 ${b - 4.6}M18.8 ${b - 7}L23.2 ${b - 7.7}`, width: 1.3, stroke: W }, { d: circle(21.5, a, 1.9), fill: c === '#f6c85f' ? W : '#f6c85f' }]; },
    dotted: (g, c) => { const b = g.top + 2, a = Math.max(2.2, b - 11); return [{ d: P`M14 ${b}L21.5 ${a}L26.5 ${b - 0.6}Q20 ${b + 1} 14 ${b}Z`, fill: c }, ...[[18, b - 2], [23.2, b - 2.6], [20.8, b - 5.6], [22.2, b - 8.4]].map(([x, y]) => ({ d: circle(x!, y!, 0.8), fill: W, stroke: 'none' })), { d: circle(21.5, a, 1.9), fill: W }]; },
    plain: (g, c) => { const b = g.top + 2, a = Math.max(2.2, b - 11); return [{ d: P`M14 ${b}L21.5 ${a}L26.5 ${b - 0.6}Q20 ${b + 1} 14 ${b}Z`, fill: c }, { d: P`M${21.5} ${a}l-1.6 -2.2M${21.5} ${a}l0.4 -2.6M${21.5} ${a}l2.2 -1.6`, width: 1.2 }]; },
  } },
  crown: { colors: ['gold', 'silver', 'rose', 'bronze', 'ink', 'purple'], types: {
    classic: (g, c) => { const b = g.top + 1.8, t = Math.max(1, b - 7); return [{ d: P`M13.5 ${b}L13 ${t + 1}L16.8 ${b - 3}L20 ${t}L23.2 ${b - 3}L27 ${t + 1}L26.5 ${b}Q20 ${b + 1} 13.5 ${b}Z`, fill: c }, { d: circle(20, b - 1.4, 0.9), fill: '#d8584a' }]; },
    tall: (g, c) => { const b = g.top + 1.8, t = Math.max(0, b - 9); return [{ d: P`M13 ${b}L12.5 ${t + 1.5}L15.5 ${b - 4}L17.8 ${t}L20 ${b - 4}L22.2 ${t}L24.5 ${b - 4}L27.5 ${t + 1.5}L27 ${b}Q20 ${b + 1} 13 ${b}Z`, fill: c }, ...[[12.5, t + 1.5], [17.8, t], [22.2, t], [27.5, t + 1.5]].map(([x, y]) => ({ d: circle(x!, y!, 0.9), fill: W, width: 1 })), { d: P`M13.2 ${b - 2}Q20 ${b - 1} 26.8 ${b - 2}`, width: 1.1 }]; },
    tiara: (g, c) => { const b = g.top + 1.6; return [{ d: P`M13 ${b}Q20 ${b - 2.6} 27 ${b}`, width: 2, stroke: c }, { d: P`M15.5 ${b - 1.4}L17 ${b - 4}L18.2 ${b - 1.9}M21.8 ${b - 1.9}L23 ${b - 4}L24.5 ${b - 1.4}M18.5 ${b - 2}L20 ${b - 6.2}L21.5 ${b - 2}Z`, fill: c, width: 1.2 }, { d: circle(20, b - 3.4, 0.9), fill: '#7fa6e0', width: 0.8 }]; },
  } },
  beanie: { colors: ['blue', 'red', 'green', 'purple', 'orange', 'pink', 'gray', 'ink'], types: {
    pompom: (g, c) => beanie(g, c, true, false),
    plain: (g, c) => beanie(g, c, false, false),
    striped: (g, c) => beanie(g, c, true, true),
  } },
  headphones: { colors: ['red', 'ink', 'blue', 'green', 'purple', 'pink', 'gold', 'white'], types: {
    classic: (g, c) => { const s = g.half + 0.6, y = g.ey; return [{ d: P`M${20 - s} ${y - 1}C${20 - s} ${g.top - 5} ${20 + s} ${g.top - 5} ${20 + s} ${y - 1}`, width: 2.2 }, { d: P`M${20 - s - 2.2} ${y - 3.5}h3.6v8h-3.6Z`, fill: c }, { d: P`M${20 + s - 1.4} ${y - 3.5}h3.6v8h-3.6Z`, fill: c }]; },
    headset: (g, c) => { const s = g.half + 0.6, y = g.ey; return [{ d: P`M${20 - s} ${y - 1}C${20 - s} ${g.top - 5} ${20 + s} ${g.top - 5} ${20 + s} ${y - 1}`, width: 2.2 }, { d: P`M${20 - s - 0.4} ${y + 2}Q${20 - s + 1} ${g.my + 2} ${16} ${g.my + 1}`, width: 1.3 }, { d: circle(15.6, g.my + 1, 1.2), fill: INK }, { d: P`M${20 - s - 2.4} ${y - 4}h4v9h-4Z`, fill: c }, { d: P`M${20 + s - 1.6} ${y - 4}h4v9h-4Z`, fill: c }]; },
    earmuffs: (g, c) => { const s = g.half + 0.4, y = g.ey; return [{ d: P`M${20 - s} ${y - 2}C${20 - s} ${g.top - 4} ${20 + s} ${g.top - 4} ${20 + s} ${y - 2}`, width: 1.6 }, { d: circle(20 - s, y, 3.6), fill: c, width: 1.6 }, { d: circle(20 + s, y, 3.6), fill: c, width: 1.6 }, { d: P`M${20 - s - 1.5} ${y - 1.4}l0.8 -0.8M${20 + s - 1.5} ${y - 1.4}l0.8 -0.8`, width: 1, stroke: W }]; },
  } },
  tie: { colors: ['red', 'blue', 'ink', 'green', 'purple', 'gold', 'pink', 'orange'], types: {
    bow: (g, c) => { const y = Math.min(g.my + 6.5, 35.5); return [{ d: P`M20 ${y}L15.5 ${y - 2.6}V${y + 2.6}Z M20 ${y}L24.5 ${y - 2.6}V${y + 2.6}Z`, fill: c, width: 1.5 }, { d: circle(20, y, 1.3), fill: INK }]; },
    polkabow: (g, c) => { const y = Math.min(g.my + 6.5, 35.5); return [{ d: P`M20 ${y}L15.5 ${y - 2.6}V${y + 2.6}Z M20 ${y}L24.5 ${y - 2.6}V${y + 2.6}Z`, fill: c, width: 1.5 }, ...[[16.8, y - 0.8], [17.2, y + 1.2], [23.2, y - 0.8], [22.8, y + 1.2]].map(([x, yy]) => ({ d: circle(x!, yy!, 0.45), fill: W, stroke: 'none' })), { d: circle(20, y, 1.3), fill: INK }]; },
    necktie: (g, c) => { const y = Math.min(g.my + 5, 34); return [{ d: P`M18.6 ${y}H21.4L20.9 ${y + 1.8}H19.1Z`, fill: c, width: 1.3 }, { d: P`M19.1 ${y + 1.8}H20.9L22 ${y + 7.5}L20 ${y + 9.2}L18 ${y + 7.5}Z`, fill: c, width: 1.3 }, { d: P`M19.4 ${y + 4}l1.4 -0.8M19.1 ${y + 6}l2 -1.1`, width: 0.8, stroke: W }]; },
  } },
  scarf: { colors: ['red', 'blue', 'green', 'gold', 'purple', 'pink', 'orange', 'gray'], types: {
    knit: (g, c) => scarf(g, c, false),
    striped: (g, c) => scarf(g, c, true),
    bandana: (g, c) => { const y = Math.min(g.my + 5, 34), w = g.half - 0.8; return [{ d: P`M${20 - w} ${y - 1}Q20 ${y + 1.5} ${20 + w} ${y - 1}L20 ${y + 7}Z`, fill: c, width: 1.6 }, ...[[17, y + 1.2], [23, y + 1.2], [20, y + 4]].map(([x, yy]) => ({ d: circle(x!, yy!, 0.55), fill: W, stroke: 'none' }))]; },
  } },
  mustache: { colors: ['ink', 'brown', 'ginger', 'blonde', 'gray', 'white'], types: {
    classic: (g, c) => { const y = g.my - 2; return [{ d: P`M20 ${y}C18.5 ${y - 1.8} 15 ${y - 1.8} 13.6 ${y + 0.6}C13.2 ${y + 1.3} 13.6 ${y + 1.5} 14.2 ${y + 1}C15.8 ${y + 2.4} 18.4 ${y + 1.8} 20 ${y + 0.6}C21.6 ${y + 1.8} 24.2 ${y + 2.4} 25.8 ${y + 1}C26.4 ${y + 1.5} 26.8 ${y + 1.3} 26.4 ${y + 0.6}C25 ${y - 1.8} 21.5 ${y - 1.8} 20 ${y}Z`, fill: c, width: 1.4 }]; },
    handlebar: (g, c) => { const y = g.my - 2; return [{ d: P`M20 ${y}C18 ${y - 1.6} 15.5 ${y - 1} 14.2 ${y + 0.6}C12.8 ${y + 1.4} 11.2 ${y + 0.4} 11.6 ${y - 1.6}C11.9 ${y - 2.6} 13 ${y - 2.5} 13.1 ${y - 1.7}C12.5 ${y - 0.6} 13.8 ${y + 0.2} 14.6 ${y - 0.4}C16.3 ${y + 1.7} 18.6 ${y + 1.5} 20 ${y + 0.6}C21.4 ${y + 1.5} 23.7 ${y + 1.7} 25.4 ${y - 0.4}C26.2 ${y + 0.2} 27.5 ${y - 0.6} 26.9 ${y - 1.7}C27 ${y - 2.5} 28.1 ${y - 2.6} 28.4 ${y - 1.6}C28.8 ${y + 0.4} 27.2 ${y + 1.4} 25.8 ${y + 0.6}C24.5 ${y - 1} 22 ${y - 1.6} 20 ${y}Z`, fill: c, width: 1.2 }]; },
    walrus: (g, c) => { const y = g.my - 2.6; return [{ d: P`M20 ${y - 0.4}C17 ${y - 2.2} 14 ${y - 1.4} 13.8 ${y + 1.4}L14 ${y + 4}L15.2 ${y + 2.8}L16.4 ${y + 4.2}L17.6 ${y + 2.9}L18.8 ${y + 4.2}L20 ${y + 3}L21.2 ${y + 4.2}L22.4 ${y + 2.9}L23.6 ${y + 4.2}L24.8 ${y + 2.8}L26 ${y + 4}L26.2 ${y + 1.4}C26 ${y - 1.4} 23 ${y - 2.2} 20 ${y - 0.4}Z`, fill: c, width: 1.3 }]; },
    pencil: (g, c) => { const y = g.my - 1.4; return [{ d: P`M15.5 ${y + 0.2}Q17.5 ${y - 1} 19.6 ${y - 0.2}M20.4 ${y - 0.2}Q22.5 ${y - 1} 24.5 ${y + 0.2}`, width: 1.5, stroke: c === W ? '#bfb9b1' : c }]; },
  } },
  pipe: { colors: ['brown', 'dark', 'red', 'ink', 'cream', 'gold'], types: {
    classic: (g, c) => { const y = g.my + 1; return [{ d: P`M22.5 ${y}L28.2 ${y + 1.8}`, width: 2 }, { d: P`M27 ${y - 2.5}H31.6V${y + 1}Q31.6 ${y + 3.6} 29.3 ${y + 3.6}Q27 ${y + 3.6} 27 ${y + 1}Z`, fill: c, width: 1.6 }, smoke(29.3, y - 4.5)]; },
    bent: (g, c) => { const y = g.my + 1; return [{ d: P`M22.5 ${y}Q26 ${y + 0.6} 27.2 ${y + 4}`, width: 2 }, { d: P`M26.4 ${y + 0.8}H31.4V${y + 4.4}Q31.4 ${y + 7} 28.9 ${y + 7}Q26.4 ${y + 7} 26.4 ${y + 4.4}Z`, fill: c, width: 1.6 }, smoke(28.9, y - 1)]; },
    long: (g, c) => { const y = g.my + 1; return [{ d: P`M22.5 ${y}L31.5 ${y + 3}`, width: 1.6 }, { d: P`M30.6 ${y}H34.2V${y + 3}Q34.2 ${y + 5} 32.4 ${y + 5}Q30.6 ${y + 5} 30.6 ${y + 3}Z`, fill: c, width: 1.5 }, smoke(32.4, y - 2)]; },
  } },
};
function smoke(x: number, y: number): S { return { d: P`M${x} ${y}q-1.4 -1.5 0 -3q1.4 -1.5 0 -3`, width: 1, stroke: '#bfb9b1' }; }
function beanie(g: G, c: string, pom: boolean, stripes: boolean): S[] {
  const b = g.top + 3.8, w = Math.min(g.half - 0.5, 12.5), out: S[] = [{ d: P`M${20 - w} ${b}C${20 - w} ${g.top - 5} ${20 + w} ${g.top - 5} ${20 + w} ${b}Z`, fill: c }];
  if (stripes) out.push({ d: P`M${20 - w + 1.2} ${b - 4.4}Q20 ${b - 6} ${20 + w - 1.2} ${b - 4.4}`, width: 1.4, stroke: W });
  out.push({ d: P`M${20 - w - 0.6} ${b - 2.4}Q20 ${b - 4} ${20 + w + 0.6} ${b - 2.4}L${20 + w + 0.6} ${b + 0.6}Q20 ${b - 1} ${20 - w - 0.6} ${b + 0.6}Z`, fill: c, width: 1.8 }, { d: P`M${20 - w + 2} ${b - 2.4}v2M${20 - w + 5} ${b - 3}v2M${20 + w - 2} ${b - 2.4}v2M${20 + w - 5} ${b - 3}v2M20 ${b - 3.2}v2`, width: 0.8, stroke: INK });
  if (pom) out.push({ d: circle(20, Math.max(1, g.top - 2.6), 2), fill: c === W ? '#f29bb8' : W });
  return out;
}
function scarf(g: G, c: string, stripes: boolean): S[] {
  const y = Math.min(g.my + 5.5, 34.5), w = g.half - 0.3;
  const out: S[] = [{ d: P`M${20 - w} ${y - 1.5}Q20 ${y + 1.5} ${20 + w} ${y - 1.5}L${20 + w} ${y + 2.5}Q20 ${y + 5.5} ${20 - w} ${y + 2.5}Z`, fill: c, width: 1.6 }, { d: P`M${20 + w * 0.35} ${y + 2.5}L${20 + w * 0.3} ${y + 9}H${20 + w * 0.7}L${20 + w * 0.68} ${y + 1.8}`, fill: c, width: 1.6 }];
  out.push(stripes ? { d: P`M${20 - w * 0.55} ${y}v3.4M${20 - w * 0.15} ${y + 0.9}v3.2M${20 + w * 0.36} ${y + 6}h${w * 0.33}`, width: 1.2, stroke: W } : { d: P`M${20 - w * 0.4} ${y + 0.4}v2.6M${20 - w * 0.1} ${y + 0.9}v2.6`, width: 1, stroke: W });
  return out;
}

/** Accessory names, types and colors; the first type and color are the defaults. */
export const ACCESSORIES: Record<string, { types: string[]; colors: string[] }> = Object.fromEntries(
  Object.entries(ACC).map(([k, a]) => [k, { types: Object.keys(a.types), colors: a.colors }]),
);

/** `<acc>[-<type>[-<color>]]`, filled with the defaults; null when anything is unknown. */
export function parseAccessory(suffix: string): { acc: string; type: string; color: string } | null {
  const [acc = '', type, color, ...rest] = suffix.split('-');
  const a = Object.hasOwn(ACC, acc) ? ACCESSORIES[acc]! : undefined;
  if (!a || rest.length || (type !== undefined && !a.types.includes(type))) return null;
  if (color !== undefined && !a.colors.includes(color)) return null;
  return { acc, type: type ?? a.types[0]!, color: color ?? a.colors[0] ?? '' };
}

const toShape = (s: S): AvatarShape => ({ d: s.d, width: s.width, ...(s.fill && { color: s.fill }), ...(s.stroke && { stroke: s.stroke }) });
