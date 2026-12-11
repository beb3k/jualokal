/**
 * Dialogue, captions and sound effects for "The First Photo".
 *
 * Timing is in comic progress (scene N rests at N). A line types itself in
 * across `type` and leaves across `leave`, so scrubbing backward reverses it.
 * Placement is a point in the anchor panel (fractions of its box) and the
 * corner of the bubble that sits on that point.
 */

export type LineKind = "speech" | "thought" | "caption" | "sfx";
export type Anchor = "wide" | "tall" | "card" | "screen" | "pairL" | "pairR";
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

  // 2. The wish — the branch is empty.
  {
    id: "s1",
    scene: 1,
    kind: "speech",
    text: "If only I had a real camera…",
    type: [0.86, 0.93],
    leave: [1.14, 1.2],
    place: { anchor: "wide", x: 0.47, y: 0.4, corner: "br", tail: "down-right", maxWidth: 0.26 },
    narrow: { x: 0.05, y: 0.04, corner: "tl", maxWidth: 0.55 },
    whisper: true,
  },

  // 3. Browsing — she looks nearby first.
  {
    id: "b1",
    scene: 2,
    kind: "thought",
    text: "Maybe someone nearby is selling one.",
    type: [1.66, 1.76],
    leave: [1.84, 1.9],
    place: { anchor: "pairL", x: 0.05, y: 0.04, corner: "tl", tail: "down-right", maxWidth: 0.7 },
    narrow: { anchor: "tall", x: 0.05, y: 0.03, maxWidth: 0.6 },
  },
  {
    id: "b2",
    scene: 2,
    kind: "speech",
    text: "Nothing nearby yet.",
    type: [1.9, 1.96],
    leave: [2.12, 2.18],
    place: { anchor: "pairL", x: 0.05, y: 0.72, corner: "bl", tail: "down-right", maxWidth: 0.6 },
    narrow: { anchor: "pairR", x: 0.05, y: 0.6, maxWidth: 0.6 },
    whisper: true,
  },

  // 4. Drawer — across the neighborhood.
  {
    id: "d1",
    scene: 3,
    kind: "caption",
    text: "Across the neighborhood…",
    type: [2.86, 2.93],
    leave: [3.14, 3.2],
    place: { anchor: "tall", x: 0.04, y: 0.03, corner: "tl", maxWidth: 0.5 },
  },
  {
    id: "d2",
    scene: 3,
    kind: "thought",
    text: "Why won't this close?",
    type: [2.93, 2.99],
    leave: [3.16, 3.22],
    place: { anchor: "tall", x: 0.5, y: 0.13, corner: "tr", tail: "down-right", maxWidth: 0.42 },
  },
  {
    id: "d3",
    scene: 3,
    kind: "speech",
    text: "Oh. Two years, and I never used you.",
    type: [3.01, 3.09],
    leave: [3.22, 3.28],
    place: { anchor: "tall", x: 0.04, y: 0.95, corner: "bl", tail: "up-right", maxWidth: 0.5 },
  },

  // 5. Publish — he photographs it and lists it.
  {
    id: "p1",
    scene: 4,
    kind: "thought",
    text: "Someone nearby should use this. Just not someone at my front door.",
    type: [3.8, 3.92],
    leave: [4.06, 4.12],
    place: { anchor: "tall", x: 0.04, y: 0.04, corner: "tl", tail: "down-right", maxWidth: 0.34 },
    narrow: { maxWidth: 0.42 },
  },
  {
    id: "p2",
    scene: 4,
    kind: "speech",
    text: "Rp 950.000. Someone will love this.",
    type: [3.93, 4.0],
    leave: [4.08, 4.13],
    place: { anchor: "tall", x: 0.97, y: 0.22, corner: "tr", tail: "down-left", maxWidth: 0.34 },
    narrow: { maxWidth: 0.42 },
  },

  // 6. My Listings — his listing is live.
  {
    id: "l1",
    scene: 5,
    kind: "speech",
    text: "Active. Now someone nearby can find it.",
    type: [4.86, 4.93],
    leave: [5.14, 5.2],
    place: { anchor: "pairL", x: 0.05, y: 0.62, corner: "bl", tail: "down-right", maxWidth: 0.62 },
    narrow: { anchor: "pairR", x: 0.04, y: 0.31, maxWidth: 0.6 },
  },
  {
    id: "l2",
    scene: 5,
    kind: "caption",
    text: "Only he sees his home anchor. Buyers never do.",
    type: [4.94, 5.02],
    leave: [5.14, 5.2],
    place: { anchor: "pairL", x: 0.04, y: 0.03, corner: "tl", maxWidth: 0.72 },
    narrow: { anchor: "pairR", x: 0.04, y: 0.1, maxWidth: 0.52 },
  },

  // 7. Nearby — back on her phone, the camera is there.
  {
    id: "n1",
    scene: 6,
    kind: "speech",
    text: "1–3 km? I can get there by bike.",
    type: [5.86, 5.95],
    leave: [6.2, 6.26],
    place: { anchor: "pairL", x: 0.05, y: 0.94, corner: "bl", tail: "up-left", maxWidth: 0.56 },
    narrow: { anchor: "pairR", x: 0.04, y: 0.38, maxWidth: 0.62 },
  },
  {
    id: "n2",
    scene: 6,
    kind: "caption",
    text: "She sees how far it is. She never sees where he lives.",
    type: [5.96, 6.06],
    leave: [6.2, 6.26],
    place: { anchor: "pairL", x: 0.04, y: 0.03, corner: "tl", maxWidth: 0.72 },
    narrow: { anchor: "pairR", x: 0.04, y: 0.1, maxWidth: 0.5 },
  },

  // 8. Payment held.
  {
    id: "h1",
    scene: 7,
    kind: "speech",
    text: "So I pay now, but he only gets it when I have the camera?",
    type: [6.84, 6.95],
    leave: [7.06, 7.1],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.38 },
    narrow: { x: 0.06, y: 0.4, maxWidth: 0.8 },
  },
  {
    id: "h2",
    scene: 7,
    kind: "caption",
    text: "The money waits in escrow.",
    type: [6.96, 7.01],
    leave: [7.06, 7.1],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0.06, y: 0.125, maxWidth: 0.7 },
  },

  // 9. At the café.
  {
    id: "c1",
    scene: 8,
    kind: "speech",
    text: "The red strap gave me away?",
    type: [7.88, 7.95],
    leave: [8.22, 8.28],
    place: { anchor: "wide", x: 0.08, y: 0.05, corner: "tl", tail: "down-right", maxWidth: 0.28 },
    narrow: { x: 0.04, y: 0.04, maxWidth: 0.46 },
  },
  {
    id: "c2",
    scene: 8,
    kind: "speech",
    text: "Can I take a test shot first?",
    type: [7.96, 8.03],
    leave: [8.24, 8.3],
    place: { anchor: "wide", x: 0.95, y: 0.05, corner: "tr", tail: "down-left", maxWidth: 0.28 },
    narrow: { x: 0.96, y: 0.04, maxWidth: 0.46 },
  },
  {
    id: "c3",
    scene: 8,
    kind: "sfx",
    text: "click",
    type: [8.05, 8.08],
    leave: [8.22, 8.26],
    place: { anchor: "wide", x: 0.47, y: 0.38, corner: "c", rotate: -6 },
  },

  // 10. One confirmation.
  {
    id: "o1",
    scene: 9,
    kind: "speech",
    text: "It works. I'm confirming.",
    type: [8.84, 8.92],
    leave: [9.16, 9.22],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.34 },
    narrow: { x: 0.94, y: 0.4, corner: "br", tail: "down-right", maxWidth: 0.6 },
  },
  {
    id: "o2",
    scene: 9,
    kind: "caption",
    text: "One confirmation. The money still waits.",
    type: [8.93, 9.01],
    leave: [9.16, 9.22],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0, y: -0.015, corner: "bl", maxWidth: 1 },
  },

  // 11. Payment released.
  {
    id: "r1",
    scene: 10,
    kind: "speech",
    text: "Handover confirmed.",
    type: [9.55, 9.62],
    leave: [10.04, 10.1],
    place: { anchor: "card", x: 0.06, y: 0.9, corner: "bl", tail: "down", maxWidth: 0.3 },
    narrow: { x: 0.94, y: 0.4, corner: "br", tail: "down-right", maxWidth: 0.6 },
  },
  {
    id: "r2",
    scene: 10,
    kind: "caption",
    text: "Both confirmed. Now the seller gets paid.",
    type: [9.8, 9.9],
    leave: [10.04, 10.1],
    place: { anchor: "card", x: 0.055, y: 0.17, corner: "tl", maxWidth: 0.34 },
    narrow: { x: 0, y: -0.015, corner: "bl", maxWidth: 1 },
  },

  // 12. First photo.
  {
    id: "f1",
    scene: 11,
    kind: "sfx",
    text: "tap tap",
    type: [10.36, 10.4],
    leave: [10.5, 10.54],
    place: { anchor: "screen", x: 0.68, y: 0.3, corner: "c", rotate: 7 },
  },
  {
    id: "f2",
    scene: 11,
    kind: "speech",
    text: "Hold still…",
    type: [10.44, 10.5],
    leave: [10.58, 10.62],
    place: { anchor: "screen", x: 0.5, y: 0.78, corner: "c", tail: "down" },
    whisper: true,
  },
  {
    id: "f3",
    scene: 11,
    kind: "sfx",
    text: "CLICK",
    type: [10.6, 10.63],
    leave: [10.76, 10.84],
    place: { anchor: "screen", x: 0.5, y: 0.5, corner: "c", rotate: -4 },
  },
];

/** The lines of one scene, for screen readers and reduced motion. */
export const sceneLines = (scene: number) => COMIC_LINES.filter((line) => line.scene === scene);
