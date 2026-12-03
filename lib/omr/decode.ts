/**
 * OMR decoder — read a scanned/photographed answer sheet back into answers.
 *
 * Deliberately dependency-free and DOM-free: the input is a plain grayscale
 * buffer, so the same code runs in the browser (fed from a canvas) and in the
 * unit tests (fed from a synthetic sheet). No OpenCV, no WASM, no worker.
 *
 * The pipeline, in order:
 *
 *   1. Otsu threshold          — pick the ink/paper split from the image itself,
 *                                so a grey phone photo and a crisp flatbed scan
 *                                binarise to the same thing.
 *   2. Corner marker search    — the largest square-ish blob in each corner
 *                                quadrant, by connected components.
 *   3. Homography              — the four marker centres pin sheet millimetres
 *                                to image pixels. This is what absorbs scale,
 *                                translation, a crooked feed and the mild
 *                                perspective of a hand-held photo, and it is
 *                                why the sheet does not need to be scanned at
 *                                any particular DPI.
 *   4. Orientation             — try all four corner assignments, keep the one
 *                                where the asymmetric orientation dot is dark.
 *                                An upside-down sheet decodes correctly instead
 *                                of producing a page of garbage answers.
 *   5. Bubble sampling         — sample the inner disc of each bubble (never the
 *                                printed ring) and take the dark fraction, on a
 *                                LOCALLY thresholded copy of the image: a pixel
 *                                is ink when it is clearly darker than the paper
 *                                around it. Otsu's single cutoff (step 1) finds
 *                                the black printed markers well but can land
 *                                darker than a pencil mark — then every mark in
 *                                that part of the photo reads as blank, which is
 *                                how whole bands of a phone photo came back
 *                                empty. Uneven light (a shadow, a bright patch)
 *                                moves the paper, and the local cutoff with it.
 *
 * Step 2 has a fallback. The corner search assumes the sheet fills the image,
 * which a phone photo of one sheet does. A cut half / quarter strip laid on a
 * flatbed does not — it sits in one corner of an A4-sized scan — and neither
 * does an uncut page of strips. When the corner search finds nothing, the
 * WHOLE image is searched for marker-like squares and every rectangle of four
 * that has the sheet's proportions is tried, best first, each set of markers
 * used once. That is also what reads several strips laid side by side in one
 * scan (`decodeSheets`).
 *
 * The reading of a row is RELATIVE, not a fixed cutoff: a faint pencil on a
 * washed-out photo still wins against its neighbours, and two marks of similar
 * weight are reported as a multi-mark rather than resolved by a coin flip.
 * Everything the decoder is unsure about is flagged and surfaced to the teacher
 * for confirmation — the module never invents an answer to avoid asking.
 */

import {
  choiceLetter,
  decodeStudentCode,
  type BubbleSpec,
  type Point,
  type SheetFormat,
  type SheetLayout,
} from "./layout";

export interface GrayImage {
  width: number;
  height: number;
  /** One byte per pixel, 0 = black … 255 = white. */
  data: Uint8Array;
}

/** Structural shape of a canvas ImageData; typed here so tests need no DOM. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export const MULTI_MARK = "?";
export const BLANK = "";

/** Below this dark fraction, the strongest bubble in a row is still no mark. */
const MIN_FILL = 0.3;
/** A runner-up this close to the winner means the learner marked two. */
const AMBIGUITY_RATIO = 0.75;
/** A winner below this is accepted but flagged for the teacher to eyeball. */
const LOW_CONFIDENCE_FILL = 0.45;
/** Fraction of the bubble diameter sampled, keeping clear of the printed ring. */
const SAMPLE_RADIUS_FRACTION = 0.35;
/** Corner quadrant searched for each marker, as a fraction of the image. */
const CORNER_REGION = 0.35;

export interface DecodeFlags {
  /** True when the sheet had to be turned to be read. */
  rotated: boolean;
  /** ID block was blank, multi-marked or failed its check digit. */
  idUnreadable: boolean;
  /** Item numbers where two or more bubbles were marked. */
  multiMarkItems: number[];
  /** Item numbers left blank. */
  blankItems: number[];
  /** Item numbers read faintly — probably right, worth a look. */
  lowConfidenceItems: number[];
}

export interface DecodedSheet {
  /** Learner id read from the pre-printed ID block; null when unreadable. */
  studentId: number | null;
  /** One response per layout row, in item order. "" blank, "?" multi-mark. */
  answers: string[];
  /** Raw dark fractions per item per choice — shown in the review UI. */
  fills: number[][];
  flags: DecodeFlags;
}

export type DecodeResult =
  | { ok: true; sheet: DecodedSheet }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
// Image helpers
// ---------------------------------------------------------------------------

/** Flatten RGBA (a canvas ImageData) to luminance. */
export function toGrayImage(image: RgbaImage): GrayImage {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < out.length; i += 4, p += 1) {
    // Rec. 601 luma — closer to perceived darkness than a flat mean, which
    // matters for coloured pens and the blue-ish cast of phone photos.
    out[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  return { width, height, data: out };
}

/**
 * Box-average down to a bounded size. Scans arrive at anything from 150 to 600
 * DPI; past roughly 1600px across, the extra pixels buy no accuracy (a 4mm
 * bubble is already 30px) and cost real time in the flood fill. Averaging
 * rather than sampling also suppresses the speckle of a cheap scanner.
 */
export function downscaleGray(gray: GrayImage, maxDim = 1600): GrayImage {
  const factor = Math.max(gray.width, gray.height) / maxDim;
  if (factor <= 1) return gray;

  const width = Math.max(1, Math.round(gray.width / factor));
  const height = Math.max(1, Math.round(gray.height / factor));
  const out = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const sy0 = Math.floor((y * gray.height) / height);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * gray.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx0 = Math.floor((x * gray.width) / width);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * gray.width) / width));
      let sum = 0;
      let n = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        for (let sx = sx0; sx < sx1; sx += 1) {
          sum += gray.data[sy * gray.width + sx];
          n += 1;
        }
      }
      out[y * width + x] = sum / n;
    }
  }
  return { width, height, data: out };
}

/** Otsu's method: the threshold maximising between-class variance. */
export function otsuThreshold(gray: GrayImage): number {
  const histogram = new Array<number>(256).fill(0);
  for (let i = 0; i < gray.data.length; i += 1) histogram[gray.data[i]] += 1;

  const total = gray.data.length;
  let sum = 0;
  for (let t = 0; t < 256; t += 1) sum += t * histogram[t];

  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let bestVariance = -1;

  for (let t = 0; t < 256; t += 1) {
    weightBackground += histogram[t];
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;

    sumBackground += t * histogram[t];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground *
      weightForeground *
      (meanBackground - meanForeground) ** 2;

    if (variance > bestVariance) {
      bestVariance = variance;
      best = t;
    }
  }
  return best;
}

/** 1 where the pixel is ink (at or below the threshold), 0 where it is paper. */
function binarize(gray: GrayImage, threshold: number): Uint8Array {
  const out = new Uint8Array(gray.width * gray.height);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = gray.data[i] <= threshold ? 1 : 0;
  }
  return out;
}

/**
 * How much darker than the local mean a pixel must be to count as ink when
 * reading bubbles (Bradley–Roth adaptive threshold).
 */
const LOCAL_DARKNESS = 0.15;
/** Local window side, as a fraction of the image's longer side. */
const LOCAL_WINDOW_FRACTION = 1 / 8;

/**
 * 1 where the pixel is clearly darker than the mean of the window around it
 * (Bradley–Roth, via an integral image). Used for bubble sampling only — the
 * window is many bubbles wide, so a shaded bubble is judged against the paper
 * near it rather than against one cutoff for the whole photo.
 */
export function binarizeLocal(gray: GrayImage): Uint8Array {
  const { width, height, data } = gray;
  const stride = width + 1;
  // Max sum = 255 × 1600 × ~2300 ≈ 9.4e8, inside Uint32.
  const integral = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += data[y * width + x];
      integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + rowSum;
    }
  }

  const half = Math.max(
    4,
    Math.round((Math.max(width, height) * LOCAL_WINDOW_FRACTION) / 2),
  );
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width, x + half + 1);
      const sum =
        integral[y1 * stride + x1] -
        integral[y0 * stride + x1] -
        integral[y1 * stride + x0] +
        integral[y0 * stride + x0];
      const area = (x1 - x0) * (y1 - y0);
      out[y * width + x] =
        data[y * width + x] * area <= sum * (1 - LOCAL_DARKNESS) ? 1 : 0;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Corner markers
// ---------------------------------------------------------------------------

interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Every square-ish solid blob inside a region, by iterative flood fill.
 *
 * The shape tests are what keep it from locking onto a block of header text or
 * the edge shadow of a scanned page: a marker is near-square, solidly filled,
 * and a plausible fraction of the page across.
 *
 * All survivors are returned rather than only the biggest, because "biggest"
 * is not what a corner marker is. A scanner app's watermark — CamScanner
 * stamps a rounded-square logo in the bottom-right corner of every page it
 * exports — is square-ish, solid enough and LARGER than the printed marker, so
 * a largest-wins rule hands the decoder that logo as a corner and skews every
 * sampled position on the sheet. `chooseMarkerQuad` picks between candidates on
 * evidence that actually distinguishes them.
 */
interface MarkerCandidate extends Point {
  area: number;
  /** Mean of the bounding box's sides — the marker's apparent size. */
  side: number;
  /** Filled fraction of that box: a printed square ~1, a logo or glyph less. */
  solidity: number;
}

/** Candidates kept per corner. Enough for a watermark, a fold and the marker. */
const MARKER_CANDIDATES_PER_CORNER = 4;

function findMarkerCandidates(
  bin: Uint8Array,
  width: number,
  region: Region,
  minSide: number,
  maxSide: number,
  keep = MARKER_CANDIDATES_PER_CORNER,
): MarkerCandidate[] {
  const seen = new Uint8Array((region.x1 - region.x0) * (region.y1 - region.y0));
  const regionWidth = region.x1 - region.x0;
  const found: MarkerCandidate[] = [];
  const stack: number[] = [];

  for (let y = region.y0; y < region.y1; y += 1) {
    for (let x = region.x0; x < region.x1; x += 1) {
      const localIndex = (y - region.y0) * regionWidth + (x - region.x0);
      if (seen[localIndex] || !bin[y * width + x]) continue;

      let area = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;

      seen[localIndex] = 1;
      stack.push(x, y);
      while (stack.length > 0) {
        const py = stack.pop() as number;
        const px = stack.pop() as number;
        area += 1;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            const ny = py + dy;
            if (
              nx < region.x0 ||
              nx >= region.x1 ||
              ny < region.y0 ||
              ny >= region.y1
            ) {
              continue;
            }
            const nIndex = (ny - region.y0) * regionWidth + (nx - region.x0);
            if (seen[nIndex] || !bin[ny * width + nx]) continue;
            seen[nIndex] = 1;
            stack.push(nx, ny);
          }
        }
      }

      const boxWidth = maxX - minX + 1;
      const boxHeight = maxY - minY + 1;
      const aspect = boxWidth / boxHeight;
      const solidity = area / (boxWidth * boxHeight);
      const sideOk =
        boxWidth >= minSide &&
        boxWidth <= maxSide &&
        boxHeight >= minSide &&
        boxHeight <= maxSide;

      if (!sideOk || aspect < 0.6 || aspect > 1.67 || solidity < 0.55) continue;
      found.push({
        x: sumX / area,
        y: sumY / area,
        area,
        side: (boxWidth + boxHeight) / 2,
        solidity,
      });
    }
  }

  // Largest first: the marker is normally among the biggest things in a corner,
  // so this keeps the shortlist short without deciding anything on size alone.
  found.sort((a, b) => b.area - a.area);
  return found.slice(0, keep);
}

/**
 * Sanity-check the quad the four candidates form against the rectangle the
 * markers actually make on the sheet.
 *
 * Without this, a page whose markers are cropped off happily locks onto
 * whatever else is dark near the corners — an ID bubble, the orientation dot —
 * and returns a full page of confident nonsense. Every check below is a shape
 * that a real marker quad cannot have, however the page was scanned:
 *
 *   - the four blobs are the same printed square, so their areas must be
 *     comparable; a bubble or a dot is an order of magnitude off;
 *   - opposite sides are parallel on paper, so perspective may shorten them but
 *     cannot halve one against the other;
 *   - the quad's proportions are fixed by the sheet.
 */
function isPlausibleMarkerQuad(
  quad: MarkerCandidate[],
  layout: SheetLayout,
): boolean {
  const areas = quad.map((c) => c.area);
  if (Math.max(...areas) > Math.min(...areas) * 3) return false;

  const [tl, tr, br, bl] = quad;
  const topWidth = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const bottomWidth = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftHeight = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightHeight = Math.hypot(br.x - tr.x, br.y - tr.y);

  const balanced = (a: number, b: number) =>
    Math.min(a, b) > 0 && Math.max(a, b) / Math.min(a, b) <= 1.3;
  if (!balanced(topWidth, bottomWidth)) return false;
  if (!balanced(leftHeight, rightHeight)) return false;

  const expectedAspect =
    (layout.markers[1].x - layout.markers[0].x) /
    (layout.markers[3].y - layout.markers[0].y);
  const aspect =
    (topWidth + bottomWidth) / 2 / ((leftHeight + rightHeight) / 2);
  return aspect > expectedAspect * 0.7 && aspect < expectedAspect * 1.4;
}

/**
 * How wrong a set of four candidates looks as the sheet's corner markers.
 *
 * Scale-invariant on purpose: the four markers are the SAME printed square, so
 * whatever size they come out at, they come out at the same size as each other
 * and they are all solidly filled. An impostor — a watermark, a fold shadow, a
 * blot — agrees with neither. Nothing here compares a candidate against an
 * absolute expected size, because a photo where the sheet fills half the frame
 * has markers half the expected size and is perfectly readable.
 *
 * Solidity is weighted the heavier of the two: it is what separates a printed
 * solid square from a rounded logo with letters knocked out of it, and it
 * penalises nothing when all four are equally eroded by a faint scan.
 */
function markerQuadCost(quad: MarkerCandidate[]): number {
  const sides = quad.map((c) => c.side);
  const sizeSpread = Math.max(...sides) / Math.min(...sides) - 1;
  const softness =
    quad.reduce((sum, c) => sum + (1 - c.solidity), 0) / quad.length;
  return sizeSpread + 2 * softness;
}

/** Label four candidates TL, TR, BR, BL by position, as the sheet orders them. */
function labelQuad(points: MarkerCandidate[]): MarkerCandidate[] {
  const bySum = [...points].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...points].sort((a, b) => a.x - a.y - (b.x - b.y));
  return [bySum[0], byDiff[3], bySum[3], byDiff[0]];
}

/** Find all four corner markers and label them TL, TR, BR, BL by position. */
function findMarkers(
  bin: Uint8Array,
  width: number,
  height: number,
  layout: SheetLayout,
): [Point, Point, Point, Point] | null {
  const regionWidth = Math.floor(width * CORNER_REGION);
  const regionHeight = Math.floor(height * CORNER_REGION);
  // The marker is a known fraction of the page; allow a wide band around it so
  // a sheet that does not fill the scan is still accepted.
  const expected = (layout.markerSizeMm / layout.pageWidthMm) * width;
  const minSide = Math.max(3, expected * 0.35);
  const maxSide = expected * 3;

  const regions: Region[] = [
    { x0: 0, y0: 0, x1: regionWidth, y1: regionHeight },
    { x0: width - regionWidth, y0: 0, x1: width, y1: regionHeight },
    {
      x0: width - regionWidth,
      y0: height - regionHeight,
      x1: width,
      y1: height,
    },
    { x0: 0, y0: height - regionHeight, x1: regionWidth, y1: height },
  ];

  const perCorner = regions.map((region) =>
    findMarkerCandidates(bin, width, region, minSide, maxSide),
  );
  if (perCorner.some((list) => list.length === 0)) return null;

  // Try every combination of one candidate per corner — at most 4^4 = 256, each
  // costing a handful of comparisons — and keep the one that looks most like
  // four printings of the same square. Taking the largest blob per corner
  // independently is what let a corner watermark in as a marker: it wins its
  // own corner on size while disagreeing with the other three on both size and
  // shape, which is exactly what this cost sees and that one did not.
  let best: { quad: MarkerCandidate[]; cost: number } | null = null;
  for (const tl of perCorner[0]) {
    for (const tr of perCorner[1]) {
      for (const br of perCorner[2]) {
        for (const bl of perCorner[3]) {
          // Label by geometry rather than by which quadrant it was found in, so
          // a mildly rotated scan still gets a consistent quad.
          const quad = labelQuad([tl, tr, br, bl]);
          if (!isPlausibleMarkerQuad(quad, layout)) continue;
          const cost = markerQuadCost(quad);
          if (!best || cost < best.cost) best = { quad, cost };
        }
      }
    }
  }

  if (!best) return null;
  const [tl, tr, br, bl] = best.quad;
  return [tl, tr, br, bl];
}

// ---------------------------------------------------------------------------
// Whole-image marker search (the fallback)
// ---------------------------------------------------------------------------

/** Marker-like blobs kept from the whole image: 16 markers of four strips + spares. */
const GLOBAL_CANDIDATES = 24;

/**
 * Checks a quad must pass when it was assembled from anywhere in the image,
 * on top of `isPlausibleMarkerQuad`. The corner search cannot pair a marker
 * with one from a different sheet; the whole-image search can, so:
 *
 *   - the quad's sides must be the right number of marker-widths long — a
 *     rectangle spanning two strips is twice as wide as one;
 *   - its diagonals must be near equal — four markers of two strips side by
 *     side also make a parallelogram with the right side lengths.
 */
function isPlausibleFreeQuad(
  quad: MarkerCandidate[],
  layout: SheetLayout,
): boolean {
  if (!isPlausibleMarkerQuad(quad, layout)) return false;
  const [tl, tr, br, bl] = quad;
  const side = quad.reduce((sum, c) => sum + c.side, 0) / quad.length;
  const width = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
  const height = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;
  const expectedWidth = (layout.markers[1].x - layout.markers[0].x) / layout.markerSizeMm;
  const expectedHeight = (layout.markers[3].y - layout.markers[0].y) / layout.markerSizeMm;
  const within = (measured: number, expected: number) =>
    measured > expected * 0.6 && measured < expected * 1.6;
  if (!within(width / side, expectedWidth)) return false;
  if (!within(height / side, expectedHeight)) return false;
  return diagonalSkew(quad) <= 0.12;
}

/** 0 for a rectangle; grows as the quad shears into a parallelogram. */
function diagonalSkew(quad: MarkerCandidate[]): number {
  const [tl, tr, br, bl] = quad;
  const d1 = Math.hypot(br.x - tl.x, br.y - tl.y);
  const d2 = Math.hypot(bl.x - tr.x, bl.y - tr.y);
  return Math.abs(d1 - d2) / Math.max(d1, d2);
}

interface FreeQuad {
  layout: SheetLayout;
  members: MarkerCandidate[];
  corners: [Point, Point, Point, Point];
  cost: number;
}

/**
 * Every plausible marker rectangle in the image, for every layout, cheapest
 * first. The candidate search runs once; only the shape checks are per layout.
 */
function findFreeQuads(
  bin: Uint8Array,
  width: number,
  height: number,
  layouts: SheetLayout[],
): FreeQuad[] {
  const candidates = findMarkerCandidates(
    bin,
    width,
    { x0: 0, y0: 0, x1: width, y1: height },
    Math.max(3, Math.min(width, height) * 0.006),
    Math.max(width, height) * 0.12,
    GLOBAL_CANDIDATES,
  );
  const quads: FreeQuad[] = [];
  const n = candidates.length;
  for (let a = 0; a < n; a += 1) {
    for (let b = a + 1; b < n; b += 1) {
      for (let c = b + 1; c < n; c += 1) {
        for (let d = c + 1; d < n; d += 1) {
          const members = [candidates[a], candidates[b], candidates[c], candidates[d]];
          const quad = labelQuad(members);
          // labelQuad can hand back one point twice for a degenerate set.
          if (new Set(quad).size !== 4) continue;
          for (const layout of layouts) {
            if (!isPlausibleFreeQuad(quad, layout)) continue;
            quads.push({
              layout,
              members,
              corners: [quad[0], quad[1], quad[2], quad[3]],
              cost: markerQuadCost(quad) + 2 * diagonalSkew(quad),
            });
          }
        }
      }
    }
  }
  return quads.sort((x, y) => x.cost - y.cost);
}

/** True when `p` lies inside the axis-aligned box around `corners`. */
function insideBox(p: Point, corners: Point[]): boolean {
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return (
    p.x >= Math.min(...xs) &&
    p.x <= Math.max(...xs) &&
    p.y >= Math.min(...ys) &&
    p.y <= Math.max(...ys)
  );
}

const centroid = (points: Point[]): Point => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});

// ---------------------------------------------------------------------------
// Homography
// ---------------------------------------------------------------------------

/**
 * Solve the 3×3 projective transform taking four source points to four
 * destination points, returned as the eight free coefficients (h8 fixed at 1).
 */
export function solveHomography(src: Point[], dst: Point[]): number[] | null {
  if (src.length !== 4 || dst.length !== 4) return null;

  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const { x: u, y: v } = src[i];
    const { x, y } = dst[i];
    a.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    a.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  return solveLinearSystem(a, b);
}

/** Gaussian elimination with partial pivoting. */
function solveLinearSystem(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-10) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];

    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = m[row][col] / m[col][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k += 1) m[row][k] -= factor * m[col][k];
    }
  }

  return m.map((row, i) => row[n] / row[i]);
}

/** Map a sheet-millimetre point into image pixels. */
export function applyHomography(h: number[], p: Point): Point {
  const denominator = h[6] * p.x + h[7] * p.y + 1;
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / denominator,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / denominator,
  };
}

// ---------------------------------------------------------------------------
// Bubble sampling
// ---------------------------------------------------------------------------

/**
 * Dark fraction of a bubble's inner disc.
 *
 * The radius is derived from the local scale of the homography rather than a
 * global pixels-per-mm, so a perspective-warped photo samples a correctly-sized
 * disc at the far end of the page as well as the near end.
 */
function sampleFill(
  bin: Uint8Array,
  width: number,
  height: number,
  h: number[],
  bubble: BubbleSpec,
): number {
  const centre = applyHomography(h, bubble);
  const rightOf = applyHomography(h, { x: bubble.x + 1, y: bubble.y });
  const below = applyHomography(h, { x: bubble.x, y: bubble.y + 1 });
  const scaleX = Math.hypot(rightOf.x - centre.x, rightOf.y - centre.y);
  const scaleY = Math.hypot(below.x - centre.x, below.y - centre.y);
  const radius = Math.max(
    1,
    ((scaleX + scaleY) / 2) * bubble.d * SAMPLE_RADIUS_FRACTION,
  );

  const x0 = Math.max(0, Math.floor(centre.x - radius));
  const x1 = Math.min(width - 1, Math.ceil(centre.x + radius));
  const y0 = Math.max(0, Math.floor(centre.y - radius));
  const y1 = Math.min(height - 1, Math.ceil(centre.y + radius));

  let dark = 0;
  let total = 0;
  const radiusSquared = radius * radius;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = x - centre.x;
      const dy = y - centre.y;
      if (dx * dx + dy * dy > radiusSquared) continue;
      total += 1;
      dark += bin[y * width + x];
    }
  }
  return total === 0 ? 0 : dark / total;
}

interface RowReading {
  /** Winning choice index, or -1 for blank / unresolved. */
  index: number;
  multiMark: boolean;
  blank: boolean;
  lowConfidence: boolean;
}

/**
 * Resolve one row of bubbles.
 *
 * Relative, not absolute: the winner has to beat its runner-up by a margin, not
 * merely clear a fixed ink threshold. That is what lets a light pencil on a
 * bright photo read the same as a firm mark on a clean scan, while two genuine
 * marks stay a multi-mark instead of being silently reduced to the darker one.
 */
function readRow(fills: number[]): RowReading {
  let bestIndex = 0;
  for (let i = 1; i < fills.length; i += 1) {
    if (fills[i] > fills[bestIndex]) bestIndex = i;
  }
  const best = fills[bestIndex];
  let second = 0;
  for (let i = 0; i < fills.length; i += 1) {
    if (i !== bestIndex && fills[i] > second) second = fills[i];
  }

  if (best < MIN_FILL) {
    return { index: -1, multiMark: false, blank: true, lowConfidence: false };
  }
  if (second >= best * AMBIGUITY_RATIO) {
    return { index: -1, multiMark: true, blank: false, lowConfidence: false };
  }
  return {
    index: bestIndex,
    multiMark: false,
    blank: false,
    lowConfidence: best < LOW_CONFIDENCE_FILL,
  };
}

// ---------------------------------------------------------------------------
// Decode
// ---------------------------------------------------------------------------

const CORNER_ROTATIONS = [
  [0, 1, 2, 3],
  [1, 2, 3, 0],
  [2, 3, 0, 1],
  [3, 0, 1, 2],
];

/**
 * Decode one scanned answer sheet.
 *
 * Returns a failure (never a throw, never a guess) when the sheet cannot be
 * located at all — the caller shows that file as unreadable and moves on to the
 * next one rather than losing the batch.
 */
export function decodeSheet(input: GrayImage, layout: SheetLayout): DecodeResult {
  const gray = downscaleGray(input);
  const { width, height } = gray;
  const bin = binarize(gray, otsuThreshold(gray));
  const marks = binarizeLocal(gray);

  const corners = findMarkers(bin, width, height, layout);
  if (corners) return readFromCorners(marks, width, height, layout, corners);

  // The sheet does not fill the image (a strip on a flatbed): look anywhere.
  for (const quad of findFreeQuads(bin, width, height, [layout])) {
    const result = readFromCorners(marks, width, height, layout, quad.corners);
    if (result.ok) return result;
  }
  return { ok: false, reason: MARKERS_NOT_FOUND };
}

const MARKERS_NOT_FOUND =
  "Could not find the four corner markers. Make sure the whole sheet is in the frame and not cropped.";

export type MultiDecodeResult =
  | { ok: true; sheets: (DecodedSheet & { format: SheetFormat })[] }
  | { ok: false; reason: string };

/**
 * Decode every answer sheet in one image, whichever of `layouts` (one per
 * format the exam fits) it was printed in.
 *
 * A sheet that fills the image — one photo per sheet, the common case — is
 * read by the corner search exactly as `decodeSheet` reads it, and is the only
 * sheet returned. Otherwise the whole image is searched, which finds a cut
 * strip lying anywhere on a flatbed scan, several strips side by side, or an
 * uncut page of them; each marker serves one sheet at most.
 */
export function decodeSheets(
  input: GrayImage,
  layouts: SheetLayout[],
): MultiDecodeResult {
  if (layouts.length === 0) return { ok: false, reason: MARKERS_NOT_FOUND };
  const gray = downscaleGray(input);
  const { width, height } = gray;
  const bin = binarize(gray, otsuThreshold(gray));
  const marks = binarizeLocal(gray);

  let lastFailure: string | null = null;
  for (const layout of layouts) {
    const corners = findMarkers(bin, width, height, layout);
    if (!corners) continue;
    const result = readFromCorners(marks, width, height, layout, corners);
    if (result.ok) {
      return { ok: true, sheets: [{ ...result.sheet, format: layout.format }] };
    }
    lastFailure = result.reason;
  }

  const found: { at: Point; sheet: DecodedSheet & { format: SheetFormat } }[] = [];
  const used = new Set<MarkerCandidate>();
  const accepted: Point[][] = [];
  for (const quad of findFreeQuads(bin, width, height, layouts)) {
    if (quad.members.some((m) => used.has(m))) continue;
    if (accepted.some((box) => insideBox(centroid(quad.corners), box))) continue;
    const result = readFromCorners(marks, width, height, quad.layout, quad.corners);
    if (!result.ok) {
      lastFailure = result.reason;
      continue;
    }
    quad.members.forEach((m) => used.add(m));
    accepted.push(quad.corners);
    found.push({
      at: centroid(quad.corners),
      sheet: { ...result.sheet, format: quad.layout.format },
    });
  }
  if (found.length > 0) {
    // Strips sit side by side on the page: left to right is the print order.
    found.sort((a, b) => a.at.x - b.at.x || a.at.y - b.at.y);
    return { ok: true, sheets: found.map((f) => f.sheet) };
  }
  return { ok: false, reason: lastFailure ?? MARKERS_NOT_FOUND };
}

/**
 * Everything after the markers are found: orientation, ID and answers.
 * `bin` is the locally thresholded image (`binarizeLocal`), not Otsu's.
 */
function readFromCorners(
  bin: Uint8Array,
  width: number,
  height: number,
  layout: SheetLayout,
  corners: [Point, Point, Point, Point],
): DecodeResult {
  // Try every corner assignment; the orientation dot picks the right one.
  let chosen: { h: number[]; rotation: number; dot: number } | null = null;
  for (let r = 0; r < CORNER_ROTATIONS.length; r += 1) {
    const dst = CORNER_ROTATIONS[r].map((i) => corners[i]);
    const h = solveHomography([...layout.markers], dst);
    if (!h) continue;
    const dot = sampleFill(bin, width, height, h, layout.orientationDot);
    if (!chosen || dot > chosen.dot) chosen = { h, rotation: r, dot };
  }

  if (!chosen || chosen.dot < MIN_FILL) {
    return {
      ok: false,
      reason:
        "Found the corner markers but not the orientation mark. The scan may be too faint, or this may not be an answer sheet for this exam.",
    };
  }

  const { h } = chosen;

  // --- learner ID block ---
  const idDigits = layout.idColumns.map((column) => {
    const fills = column.map((bubble) =>
      sampleFill(bin, width, height, h, bubble),
    );
    const reading = readRow(fills);
    return reading.index >= 0 ? reading.index : null;
  });
  const studentId = decodeStudentCode(idDigits);

  // --- answers ---
  const answers: string[] = [];
  const fills: number[][] = [];
  const multiMarkItems: number[] = [];
  const blankItems: number[] = [];
  const lowConfidenceItems: number[] = [];

  for (const row of layout.rows) {
    const rowFills = row.bubbles.map((bubble) =>
      sampleFill(bin, width, height, h, bubble),
    );
    fills.push(rowFills);
    const reading = readRow(rowFills);

    if (reading.multiMark) {
      answers.push(MULTI_MARK);
      multiMarkItems.push(row.itemNumber);
    } else if (reading.blank) {
      answers.push(BLANK);
      blankItems.push(row.itemNumber);
    } else {
      answers.push(choiceLetter(reading.index));
      if (reading.lowConfidence) lowConfidenceItems.push(row.itemNumber);
    }
  }

  return {
    ok: true,
    sheet: {
      studentId,
      answers,
      fills,
      flags: {
        rotated: chosen.rotation !== 0,
        idUnreadable: studentId === null,
        multiMarkItems,
        blankItems,
        lowConfidenceItems,
      },
    },
  };
}

/** Browser wrapper for `decodeSheets`: canvas ImageData straight to answers. */
export function decodeImageDataSheets(
  image: RgbaImage,
  layouts: SheetLayout[],
): MultiDecodeResult {
  return decodeSheets(toGrayImage(image), layouts);
}

/** Convenience wrapper for the browser: canvas ImageData straight to answers. */
export function decodeImageData(
  image: RgbaImage,
  layout: SheetLayout,
): DecodeResult {
  return decodeSheet(toGrayImage(image), layout);
}
