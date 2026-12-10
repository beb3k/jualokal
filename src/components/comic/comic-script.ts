/**
 * Dialogue, captions and sound effects for "The First Photo".
 *
 * Timing is in comic progress (scene N rests at N). A line types itself in
 * across `type` and leaves across `leave`, so scrubbing backward reverses it.
 * Placement is a point in the anchor panel (fractions of its box) and the
 * corner of the bubble that sits on that point.
 */

export type LineKind = "speech" | "thought" | "caption" | "sfx";
export type Anchor = "wide" | "tall" | "card" | "screen";
export type Corner = "tl" | "tr" | "bl" | "br" | "c";
/** Where the bubble's tail points: toward the speaker. */
export type Tail = "down-left" | "down-right" | "up-left" | "up-right" | "down" | "none";

export type Placement = {
  anchor: Anchor;
  x: number;
  y: number;
  corner: Corner;
  tail?: Tail;
  /** Maximum width as a fraction of the anchor's width. */
  maxWidth?: number;
  rotate?: number;
};

export type ComicLine = {
  id: string;
  scene: number;
  kind: LineKind;
  text: string;
  type: [number, number];
  leave: [number, number];
  place: Placement;
  /** Overrides for portrait screens. */
  narrow?: Partial<Placement>;
  whisper?: boolean;
};

export const COMIC_LINES: ComicLine[] = [
  // 1. Window — she misses the shot.
  {
    id: "w1",
    scene: 0,
    kind: "speech",
    text: "Stay right there, little one…",
    type: [0.004, 0.05],
    leave: [0.2, 0.24],
    place: { anchor: "wide", x: 0.54, y: 0.05, corner: "tr", tail: "down-right", maxWidth: 0.3 },
    narrow: { x: 0.6, y: 0.04, maxWidth: 0.5 },
  },
  {
    id: "w2",
    scene: 0,
    kind: "sfx",
    text: "FLAP!",
    type: [0.06, 0.1],
    leave: [0.24, 0.28],
    place: { anchor: "wide", x: 0.17, y: 0.3, corner: "c", rotate: -9 },
  },
  {
    id: "w3",
    scene: 0,
    kind: "speech",
    text: "Gone. Again.",
    type: [0.15, 0.19],
    leave: [0.36, 0.4],
    place: { anchor: "wide", x: 0.56, y: 0.12, corner: "tr", tail: "down-right", maxWidth: 0.22 },
    narrow: { x: 0.62, y: 0.1, maxWidth: 0.4 },
    whisper: true,
  },
  {
    id: "w4",
    scene: 0,
    kind: "caption",
    text: "The photo walk was on Saturday. She still had no camera.",
    type: [0.21, 0.29],
    leave: [0.42, 0.47],
    place: { anchor: "wide", x: 0.03, y: 0.04, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.04, y: 0.03, maxWidth: 0.6 },
  },

  // 2. Drawer — across the neighborhood.
  {
    id: "d1",
    scene: 1,
    kind: "caption",
    text: "Across the neighborhood…",
    type: [0.86, 0.93],
    leave: [1.14, 1.2],
    place: { anchor: "tall", x: 0.04, y: 0.03, corner: "tl", maxWidth: 0.5 },
  },
  {
    id: "d2",
    scene: 1,
    kind: "thought",
    text: "Why won't this close?",
    type: [0.93, 0.99],
    leave: [1.16, 1.22],
    place: { anchor: "tall", x: 0.5, y: 0.13, corner: "tr", tail: "down-right", maxWidth: 0.42 },
  },
  {
    id: "d3",
    scene: 1,
    kind: "speech",
    text: "Oh. Two years, and I never used you.",
    type: [1.01, 1.09],
    leave: [1.22, 1.28],
    place: { anchor: "tall", x: 0.04, y: 0.95, corner: "bl", tail: "up-right", maxWidth: 0.5 },
  },

  // 3. Publish — he photographs it and lists it.
  {
    id: "p1",
    scene: 2,
    kind: "thought",
    text: "Someone nearby should use this. Just not someone at my front door.",
    type: [1.8, 1.92],
    leave: [2.06, 2.12],
    place: { anchor: "tall", x: 0.04, y: 0.04, corner: "tl", tail: "down-right", maxWidth: 0.34 },
    narrow: { maxWidth: 0.42 },
  },
  {
    id: "p2",
    scene: 2,
    kind: "speech",
    text: "Rp 950.000. Someone will love this.",
    type: [1.93, 2.0],
    leave: [2.08, 2.13],
    place: { anchor: "tall", x: 0.97, y: 0.22, corner: "tr", tail: "down-left", maxWidth: 0.34 },
    narrow: { maxWidth: 0.42 },
  },

  // 4. Nearby — she finds it, but never his address.
  {
    id: "n1",
    scene: 3,
    kind: "speech",
    text: "1–3 km? I can get there by bike.",
    type: [2.86, 2.95],
    leave: [3.2, 3.26],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.36 },
    narrow: { x: 0.06, y: 0.4, maxWidth: 0.8 },
  },
  {
    id: "n2",
    scene: 3,
    kind: "caption",
    text: "She sees how far it is. She never sees where he lives.",
    type: [2.96, 3.06],
    leave: [3.2, 3.26],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.125, maxWidth: 0.8 },
  },

  // 5. Payment held.
  {
    id: "h1",
    scene: 4,
    kind: "speech",
    text: "So I pay now, but he only gets it when I have the camera?",
    type: [3.84, 3.95],
    leave: [4.06, 4.1],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.38 },
    narrow: { x: 0.06, y: 0.4, maxWidth: 0.8 },
  },
  {
    id: "h2",
    scene: 4,
    kind: "caption",
    text: "The money waits in escrow.",
    type: [3.96, 4.01],
    leave: [4.06, 4.1],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.125, maxWidth: 0.7 },
  },

  // 6. At the café.
  {
    id: "c1",
    scene: 5,
    kind: "speech",
    text: "The red strap gave me away?",
    type: [4.88, 4.95],
    leave: [5.22, 5.28],
    place: { anchor: "wide", x: 0.08, y: 0.05, corner: "tl", tail: "down-right", maxWidth: 0.28 },
    narrow: { x: 0.04, y: 0.04, maxWidth: 0.46 },
  },
  {
    id: "c2",
    scene: 5,
    kind: "speech",
    text: "Can I take a test shot first?",
    type: [4.96, 5.03],
    leave: [5.24, 5.3],
    place: { anchor: "wide", x: 0.95, y: 0.05, corner: "tr", tail: "down-left", maxWidth: 0.28 },
    narrow: { x: 0.96, y: 0.04, maxWidth: 0.46 },
  },
  {
    id: "c3",
    scene: 5,
    kind: "sfx",
    text: "click",
    type: [5.05, 5.08],
    leave: [5.22, 5.26],
    place: { anchor: "wide", x: 0.47, y: 0.38, corner: "c", rotate: -6 },
  },

  // 7. One confirmation.
  {
    id: "o1",
    scene: 6,
    kind: "speech",
    text: "It works. I'm confirming.",
    type: [5.84, 5.92],
    leave: [6.16, 6.22],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.4, maxWidth: 0.7 },
  },
  {
    id: "o2",
    scene: 6,
    kind: "caption",
    text: "One confirmation. The money still waits.",
    type: [5.93, 6.01],
    leave: [6.16, 6.22],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.125, maxWidth: 0.76 },
  },

  // 8. Payment released.
  {
    id: "r1",
    scene: 7,
    kind: "speech",
    text: "Handover confirmed.",
    type: [6.55, 6.62],
    leave: [7.04, 7.1],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.3 },
    narrow: { x: 0.06, y: 0.4, maxWidth: 0.6 },
  },
  {
    id: "r2",
    scene: 7,
    kind: "caption",
    text: "Both confirmed. Now the seller gets paid.",
    type: [6.8, 6.9],
    leave: [7.04, 7.1],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.125, maxWidth: 0.76 },
  },

  // 9. First photo.
  {
    id: "f1",
    scene: 8,
    kind: "sfx",
    text: "tap tap",
    type: [7.36, 7.4],
    leave: [7.5, 7.54],
    place: { anchor: "screen", x: 0.68, y: 0.3, corner: "c", rotate: 7 },
  },
  {
    id: "f2",
    scene: 8,
    kind: "speech",
    text: "Hold still…",
    type: [7.44, 7.5],
    leave: [7.58, 7.62],
    place: { anchor: "screen", x: 0.5, y: 0.78, corner: "c", tail: "down" },
    whisper: true,
  },
  {
    id: "f3",
    scene: 8,
    kind: "sfx",
    text: "CLICK",
    type: [7.6, 7.63],
    leave: [7.76, 7.84],
    place: { anchor: "screen", x: 0.5, y: 0.5, corner: "c", rotate: -4 },
  },
];

/** The lines of one scene, for screen readers and reduced motion. */
export const sceneLines = (scene: number) => COMIC_LINES.filter((line) => line.scene === scene);
