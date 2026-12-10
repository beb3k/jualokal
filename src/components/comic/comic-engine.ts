/**
 * Canvas engine for "The First Photo" scroll comic.
 *
 * Every frame is a pure function of comic progress (0..8): one unit per scene
 * handoff. Scenes rest on whole numbers, so a scrubber or a scene link can land
 * on a readable frame and reverse through the same pictures.
 */

export type Rect = { x: number; y: number; w: number; h: number };

export type ComicLayout = {
  W: number;
  H: number;
  narrow: boolean;
  wide: Rect;
  tall: Rect;
  card: Rect;
};

export const COMIC_SCENES = [
  {
    id: "window",
    label: "Window",
    still: "01-window",
    description: "A sparrow lifts off from a blue cup as the girl frames it with her hands.",
  },
  {
    id: "drawer",
    label: "Drawer",
    still: "02-drawer",
    description: "Across the neighborhood, the seller finds an old camera with a red strap in his drawer.",
  },
  {
    id: "publish",
    label: "Publish",
    still: "03-publish",
    description: "The seller photographs the back of his camera and publishes it for Rp 950.000.",
  },
  {
    id: "nearby",
    label: "Nearby",
    still: "04-nearby-listing",
    description: "The camera reaches a nearby buyer. She sees a distance band of 1–3 km. His home stays private.",
  },
  {
    id: "payment-held",
    label: "Payment held",
    still: "05-payment-held",
    description: "She pays. Simulated escrow holds the money. The handover is at a public Bandung café.",
  },
  {
    id: "cafe-handover",
    label: "At the café",
    still: "06-cafe-handover",
    description: "The seller passes the camera across the café table so she can test it.",
  },
  {
    id: "one-confirmation",
    label: "One confirmation",
    still: "07-one-confirmation",
    description: "The buyer accepts the camera. The seller has yet to confirm. Simulated escrow stays held.",
  },
  {
    id: "payment-released",
    label: "Payment released",
    still: "08-payment-released",
    description: "Both handover confirmations match. Simulated escrow is released to the seller.",
  },
  {
    id: "first-photo",
    label: "First photo",
    still: "09-first-photo",
    description: "The sparrow comes back to the blue cup, and she takes her first photo with the camera.",
  },
] as const;

export const COMIC_LAST = COMIC_SCENES.length - 1;

const BASE = "/comic/";
const URLS = {
  ground: "motion/window-ground.webp",
  bird: "motion/sparrow.webp",
  drawer: "panels/02-drawer.webp",
  phone: "motion/seller-phone.webp",
  product: "motion/listing-camera.webp",
  lens: "motion/camera.webp",
  inspect: "motion/inspection.webp",
  cafe: "panels/06-cafe-handover.webp",
  end: "panels/09-first-photo.webp",
} as const;
type ImageKey = keyof typeof URLS;

/** Where the phone's screen sits in seller-phone.webp, in image fractions. */
const PHONE_SCREEN = { x: 0.335, y: 0.4, w: 0.333, h: 0.115 };
/** Scenes that use a phone-shaped still in reduced motion. */
const PHONE_STILLS = new Set([2, 3, 4, 6, 7]);

const INK = "#1d382e";
const CREAM = "#f9f4e4";
const SERIF = '"EB Garamond", Georgia, serif';
const SANS = 'Inter, "Segoe UI", sans-serif';

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(v, b));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const phase = (t: number, a: number, b: number) => ease(clamp((t - a) / (b - a)));
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const blend = (a: Rect, b: Rect, t: number) =>
  rect(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.w, b.w, t), mix(a.h, b.h, t));
const sub = (r: Rect, x: number, y: number, w: number, h: number) =>
  rect(r.x + r.w * x, r.y + r.h * y, r.w * w, r.h * h);
const shift = (r: Rect, x: number, y: number) => rect(r.x + x, r.y + y, r.w, r.h);

type PlateOptions = {
  angle?: number;
  pitch?: number;
  zoom?: number;
  fx?: number;
  fy?: number;
  edge?: number;
  hook?: (x: number, y: number, dw: number, dh: number) => void;
};

type CardOptions = { angle?: number; pitch?: number; press?: number; skipArt?: boolean };

export type ComicEngine = {
  resize: () => ComicLayout;
  draw: (progress: number, now: number, reduced: boolean) => boolean;
  ready: () => boolean;
  destroy: () => void;
};

export function createComicEngine(canvas: HTMLCanvasElement, onAsset: () => void): ComicEngine {
  let ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const front = ctx;
  const curlBuffer = document.createElement("canvas");
  const images = {} as Record<ImageKey, HTMLImageElement>;
  let W = 1;
  let H = 1;
  let scale = 1;
  let narrow = false;
  let wide = rect(0, 0, 1, 1);
  let tall = rect(0, 0, 1, 1);
  let card = rect(0, 0, 1, 1);
  let introStart: number | null = null;
  let disposed = false;

  for (const [key, url] of Object.entries(URLS) as [ImageKey, string][]) {
    const pic = new Image();
    pic.decoding = "async";
    pic.onload = () => !disposed && onAsset();
    pic.src = BASE + url;
    images[key] = pic;
  }
  const stills = COMIC_SCENES.map((s) => {
    const pic = new Image();
    pic.onload = () => !disposed && onAsset();
    pic.src = BASE + "panels/" + s.still + ".webp";
    return pic;
  });
  const phoneStills = COMIC_SCENES.map((s, i) => {
    if (!PHONE_STILLS.has(i)) return stills[i];
    const pic = new Image();
    pic.onload = () => !disposed && onAsset();
    pic.src = BASE + "panels/mobile/" + s.still + ".webp";
    return pic;
  });

  function contain(aspect: number, maxW: number, maxH: number) {
    const w = Math.min(maxW, maxH * aspect);
    return rect((W - w) / 2, (H - w / aspect) / 2, w, w / aspect);
  }

  function resize(): ComicLayout {
    const bounds = canvas.getBoundingClientRect();
    W = Math.max(1, bounds.width);
    H = Math.max(1, bounds.height);
    scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    narrow = W / H < 0.93;
    const maxW = W * (narrow ? 0.935 : 0.88);
    const maxH = H * (narrow ? 0.9 : 0.91);
    wide = contain(narrow ? 0.88 : 1.63, maxW, maxH);
    tall = contain(narrow ? 0.79 : 0.84, maxW * 0.99, maxH);
    card = contain(narrow ? 0.71 : 1.58, maxW, maxH);
    return { W, H, narrow, wide, tall, card };
  }

  function text(str: string, x: number, y: number, size: number, face = SERIF, color = INK, weight = "normal") {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${face}`;
    ctx.textBaseline = "top";
    ctx.fillText(str, x, y);
  }

  function page(r: Rect, angle: number, pitch: number, paint: (w: number, h: number) => void, edge = 3) {
    if (r.w < 1 || r.h < 1) return;
    if (Math.abs(pitch) > 0.018 && Math.abs(pitch) < 1.01) {
      // Project horizontal bands of the illustrated sheet about its top binding.
      const factor = Math.min(scale, 1.5);
      const bw = Math.ceil(r.w * factor);
      const bh = Math.ceil(r.h * factor);
      if (curlBuffer.width !== bw) curlBuffer.width = bw;
      if (curlBuffer.height !== bh) curlBuffer.height = bh;
      ctx = curlBuffer.getContext("2d") as CanvasRenderingContext2D;
      ctx.setTransform(factor, 0, 0, factor, 0, 0);
      ctx.fillStyle = CREAM;
      ctx.fillRect(0, 0, r.w, r.h);
      paint(r.w, r.h);
      ctx.strokeStyle = INK;
      ctx.lineWidth = edge * 1.8;
      ctx.strokeRect(0, 0, r.w, r.h);
      const shade = ctx.createLinearGradient(0, 0, 0, r.h);
      shade.addColorStop(0, `rgba(24,40,31,${Math.abs(pitch) * 0.2})`);
      shade.addColorStop(1, "rgba(24,40,31,0)");
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, r.w, r.h);
      ctx = front;
      ctx.save();
      ctx.translate(r.x + r.w / 2, r.y);
      ctx.rotate((angle * Math.PI) / 180);
      const theta = pitch * 0.71;
      const depth = Math.max(W, H) * 1.15;
      const project = (y: number) => {
        const perspective = depth / (depth + y * Math.sin(theta));
        return [y * Math.cos(theta) * perspective, r.w * perspective];
      };
      const bands = 30;
      for (let k = 0; k < bands; k++) {
        const y0 = (k * r.h) / bands;
        const y1 = ((k + 1) * r.h) / bands;
        const [top, width] = project(y0);
        const [bottom] = project(y1);
        ctx.drawImage(curlBuffer, 0, (k * bh) / bands, bw, bh / bands, -width / 2, top, width, bottom - top + 0.4);
      }
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.transform(1, pitch * 0.045, pitch * 0.09, 1 - Math.abs(pitch) * 0.24, 0, 0);
    ctx.translate(-r.w / 2, -r.h / 2);
    ctx.shadowColor = "#19251d48";
    ctx.shadowBlur = edge * 3;
    ctx.shadowOffsetY = edge * 2;
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 0, r.w, r.h);
    ctx.shadowColor = "transparent";
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, r.w, r.h);
    ctx.clip();
    paint(r.w, r.h);
    ctx.restore();
    ctx.strokeStyle = "#27372d";
    ctx.lineWidth = edge;
    ctx.strokeRect(0, 0, r.w, r.h);
    ctx.restore();
  }

  /** Cover-fit placement of an image inside a w×h box. */
  function fit(key: ImageKey, w: number, h: number, zoom = 1, fx = 0.5, fy = 0.5) {
    const img = images[key];
    if (!img?.naturalWidth) return null;
    const factor = Math.max(w / img.naturalWidth, h / img.naturalHeight) * zoom;
    const dw = img.naturalWidth * factor;
    const dh = img.naturalHeight * factor;
    const x = clamp(w * 0.5 - dw * fx, w - dw, 0);
    const y = clamp(h * 0.5 - dh * fy, h - dh, 0);
    return { img, x, y, dw, dh };
  }

  function photo(key: ImageKey, w: number, h: number, zoom = 1, fx = 0.5, fy = 0.5, hook?: PlateOptions["hook"]) {
    const f = fit(key, w, h, zoom, fx, fy);
    if (!f) return;
    ctx.drawImage(f.img, f.x, f.y, f.dw, f.dh);
    if (hook) hook(f.x, f.y, f.dw, f.dh);
  }

  function plate(key: ImageKey, r: Rect, opts: PlateOptions = {}) {
    page(
      r,
      opts.angle || 0,
      opts.pitch || 0,
      (w, h) => photo(key, w, h, opts.zoom || 1, opts.fx ?? 0.5, opts.fy ?? 0.5, opts.hook),
      opts.edge ?? 2.6,
    );
  }

  function inset(r: Rect, side: "left" | "right") {
    const w = Math.min(r.w * (narrow ? 0.41 : 0.29), H * 0.43);
    return rect(
      side === "left" ? Math.max(8, r.x - w * 0.26) : Math.min(W - w - 8, r.x + r.w - w * 0.72),
      clamp(r.y + r.h * (side === "left" ? 0.59 : 0.16), 7, Math.max(8, H - w * 1.08 - 7)),
      w,
      w * 1.08,
    );
  }
  const launch = (r: Rect, side: "left" | "right", t: number) =>
    shift(r, (side === "left" ? -1 : 1) * (W * 0.72 + r.w) * (1 - t), H * 0.06 * (1 - t));
  const retreat = (r: Rect, t: number, side = -1) => shift(r, side * r.w * 0.12 * t, -(r.y + r.h + H * 0.16) * t);

  function windowPanel(r: Rect, t: number, intro: number) {
    page(r, -2 * (1 - intro), 1 - intro, (w, h) => {
      const zoom = mix(1.27, 1.08, intro) - 0.08 * phase(t, 0, 0.44);
      photo("ground", w, h, zoom, 0.51, 0.49, (x, y, dw, dh) => {
        const b = images.bird;
        if (!b?.naturalWidth) return;
        const flight = phase(t, 0.025, 0.48);
        ctx.save();
        ctx.translate(
          x + dw * (540 / 1800 - flight * 0.4),
          y + dh * (688 / 1200 - flight * 0.48 - 0.085 * Math.sin(flight * Math.PI)),
        );
        ctx.rotate(-flight * 0.56);
        ctx.scale(1 - flight * 0.25, 1 - flight * 0.25);
        ctx.drawImage(b, (-dw * 111) / 1800, (-dh * 125) / 1200, (dw * 222) / 1800, (dh * 251) / 1200);
        ctx.restore();
      });
      const titleAlpha = 1 - phase(t, 0.025, 0.32);
      if (titleAlpha > 0) {
        ctx.save();
        ctx.globalAlpha = titleAlpha * intro;
        const wash = ctx.createLinearGradient(0, h * 0.69, 0, h);
        wash.addColorStop(0, "#17291f00");
        wash.addColorStop(1, "#17291fd4");
        ctx.fillStyle = wash;
        ctx.fillRect(0, h * 0.69, w, h * 0.31);
        const fs = Math.min(w * 0.101, h * 0.174);
        text("The First Photo", w * 0.045, h - fs * 1.3, fs, SERIF, CREAM, "italic 500");
        ctx.restore();
      }
    });
  }

  function opening(t: number, intro: number) {
    const grow = phase(t, 0.49, 0.96);
    const leave = phase(t, 0.52, 0.95);
    ctx.save();
    if (intro < 1) {
      ctx.beginPath();
      ctx.rect(0, 0, W, wide.y + wide.h * mix(0.08, 1, intro));
      ctx.clip();
    }
    windowPanel(retreat(wide, leave), t, intro);
    ctx.restore();
    const close = phase(t, 0.07, 0.29);
    if (close > 0 && leave < 1) {
      const b = launch(inset(wide, "left"), "left", close);
      plate("ground", shift(b, 0, -H * leave), { fx: 0.73, fy: 0.24, zoom: 2.45, angle: -4 - 9 * (1 - close), edge: 3 });
    }
    const enter = phase(t, 0.28, 0.53);
    if (enter > 0) {
      const b = blend(launch(inset(wide, "right"), "right", enter), tall, grow);
      plate("drawer", b, { zoom: mix(2.45, 1, grow), fx: 0.58, fy: mix(0.66, 0.5, grow), angle: mix(5 + 10 * (1 - enter), 0, grow) });
    }
  }

  function sellerPage(t: number) {
    const rise = phase(t, 0.46, 1);
    const slide = phase(t, 0.12, 0.49);
    plate("drawer", retreat(tall, rise, -0.6), {
      zoom: 1 + 0.18 * phase(t, 0, 0.45),
      fx: 0.58,
      fy: mix(0.5, 0.65, phase(t, 0, 0.45)),
      pitch: rise,
    });
    if (slide) {
      const b = blend(launch(inset(tall, "right"), "right", slide), tall, rise);
      plate("phone", b, { fx: 0.5, fy: 0.46, zoom: mix(1.85, 1, rise), angle: 6 * (1 - rise) });
    }
    if (rise > 0.38) publishSlip(tall, phase(rise, 0.38, 1));
  }

  function publishSlip(r: Rect, k: number, off = 0) {
    if (k <= 0) return;
    const width = Math.min(W * 0.79, r.w * 0.9, 420);
    const height = width * 0.205;
    const x = clamp(r.x + r.w - width * 0.84, 8, W - width - 8);
    const y = clamp(r.y + r.h - height * 0.82, 0, H - height - 4);
    page(
      rect(x + (1 - k) * (W - x) + off, y, width, height),
      -2,
      0,
      (w, h) => {
        text("Rp 950.000", w * 0.055, h * 0.3, w * 0.061, SANS, INK, "700");
        ctx.fillStyle = INK;
        ctx.fillRect(w * 0.53, h * 0.17, w * 0.435, h * 0.67);
        text("Publish listing", w * 0.565, h * 0.36, w * 0.046, SANS, CREAM, "700");
      },
      2,
    );
  }

  function cardLayout(w: number, h: number) {
    return narrow
      ? { art: rect(w * 0.045, h * 0.105, w * 0.91, h * 0.32), info: rect(w * 0.06, h * 0.46, w * 0.88, h * 0.51) }
      : { art: rect(w * 0.035, h * 0.14, w * 0.46, h * 0.8), info: rect(w * 0.535, h * 0.2, w * 0.43, h * 0.71) };
  }

  function boxPhoto(key: ImageKey, b: Rect) {
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.beginPath();
    ctx.rect(0, 0, b.w, b.h);
    ctx.clip();
    photo(key, b.w, b.h);
    ctx.restore();
  }

  function check(x: number, y: number, r: number, k: number) {
    ctx.save();
    ctx.lineWidth = Math.max(1, r * 0.14);
    ctx.strokeStyle = INK;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    if (k > 0) {
      ctx.fillStyle = INK;
      ctx.fill();
      ctx.strokeStyle = CREAM;
      ctx.lineWidth = r * 0.22;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x - r * 0.49, y);
      const half = clamp(k / 0.39);
      ctx.lineTo(x - r * 0.49 + r * 0.36 * half, y + r * 0.36 * half);
      if (k > 0.39) {
        const tail = clamp((k - 0.39) / 0.61);
        ctx.lineTo(x - r * 0.13 + r * 0.69 * tail, y + r * 0.36 - r * 0.81 * tail);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function cardPage(r: Rect, order: boolean, buyer = 0, seller = 0, opts: CardOptions = {}) {
    page(r, opts.angle || 0, opts.pitch || 0, (w, h) => {
      const l = cardLayout(w, h);
      const a = l.art;
      const b = l.info;
      const f = Math.min(b.w / 360, b.h / (order ? 290 : 239));
      text("Jualokal", w * 0.046, h * 0.024, Math.min(h * 0.063, w * 0.082), SERIF, INK, "600");
      ctx.textAlign = "right";
      text(order ? "Orders & Handover" : "Buy nearby", w * 0.955, h * 0.047, Math.min(h * 0.035, w * 0.041), SANS);
      ctx.textAlign = "left";
      ctx.strokeStyle = "#b5bba7";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(w * 0.035, h * 0.098);
      ctx.lineTo(w * 0.965, h * 0.098);
      ctx.stroke();
      if (!opts.skipArt) boxPhoto(buyer > 0 ? "inspect" : "product", a);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.scale(f, f);
      if (order) {
        text("Digital camera", 0, 0, 32);
        text("Rp 950.000", 0, 43, 25, SANS, INK, "700");
        const released = seller >= 0.999;
        ctx.fillStyle = released ? "#d9e6be" : "#f0e2b9";
        ctx.fillRect(0, 89, 302, 37);
        text("Simulated Escrow " + (released ? "Released" : "Held"), 10, 97, 19, SANS, INK, "700");
        text("Public handover", 0, 148, 16, SANS);
        text("Bandung café", 0, 170, 26);
        check(12, 233, 10, buyer);
        text("Buyer accepted the camera", 32, 223, 19, SANS);
        check(12, 272, 10, seller);
        text("Seller confirmed handover", 32, 262, 19, SANS);
      } else {
        ctx.fillStyle = "#e3e8cd";
        ctx.fillRect(0, 0, 66, 32);
        ctx.fillRect(74, 0, 92, 32);
        text("Good", 10, 7, 17, SANS, INK, "700");
        text("1–3 km", 85, 7, 17, SANS, INK, "700");
        text("Digital camera", 0, 52, 36);
        text("Light wear on the body.", 0, 107, 19, SANS);
        text("Rp 950.000", 0, 151, 31, SANS, INK, "700");
        const press = opts.press || 0;
        ctx.fillStyle = INK;
        ctx.fillRect(press * 4, 204 + press * 2, 238 - press * 8, 43 - press * 4);
        text("Buy now  →", 22, 214 + press, 20, SANS, CREAM, "700");
      }
      ctx.restore();
    });
  }

  /** The phone screen inside a phone plate, in canvas coordinates. */
  function phoneScreen(r: Rect, zoom: number, fx: number, fy: number) {
    const f = fit("phone", r.w, r.h, zoom, fx, fy);
    if (!f) return sub(r, 0.33, 0.4, 0.34, 0.12);
    return rect(
      r.x + f.x + f.dw * PHONE_SCREEN.x,
      r.y + f.y + f.dh * PHONE_SCREEN.y,
      f.dw * PHONE_SCREEN.w,
      f.dh * PHONE_SCREEN.h,
    );
  }

  function productMatch(t: number) {
    const enter = phase(t, 0.08, 0.36);
    const grow = phase(t, 0.4, 0.9);
    const zoom = 1 + 0.22 * enter;
    const phoneRect = retreat(tall, phase(t, 0.52, 0.92));
    plate("phone", phoneRect, { zoom, fx: 0.5, fy: 0.46, pitch: grow });
    publishSlip(tall, 1, -W * phase(t, 0.02, 0.3));
    const landingArt = cardLayout(card.w, card.h).art;
    const target = shift(landingArt, card.x, card.y);
    if (grow > 0) cardPage(shift(card, 0, (H + card.h) * (1 - grow)), false, 0, 0, { skipArt: true, angle: 2 * (1 - grow) });
    if (enter > 0) {
      const start = phoneScreen(tall, zoom, 0.5, 0.46);
      const box = blend(start, target, grow);
      const b = blend(sub(start, 0.5, 0.5, 0.02, 0.02), box, enter);
      plate("product", b, { zoom: mix(1.15, 1, grow), angle: mix(-6, 0, grow), edge: 2 * (1 - grow) + 0.1 });
    }
  }

  function checkout(t: number) {
    const turn = phase(t, 0.32, 0.91);
    const outgoing = shift(card, -(card.x + card.w + 8) * turn, -H * 0.08 * turn);
    cardPage(outgoing, false, 0, 0, { angle: -turn * 9, pitch: turn, press: Math.sin(Math.PI * phase(t, 0.04, 0.35)) });
    if (turn > 0) cardPage(shift(card, (W - card.x + 12) * (1 - turn), H * 0.12 * (1 - turn)), true, 0, 0, { angle: 5 * (1 - turn), pitch: 1 - turn });
  }

  function meetup(t: number) {
    const enter = phase(t, 0.08, 0.42);
    const grow = phase(t, 0.44, 0.96);
    cardPage(retreat(card, grow), true, 0, 0, { pitch: grow });
    if (enter > 0) {
      const b = blend(launch(inset(card, "left"), "left", enter), wide, grow);
      plate("cafe", b, { zoom: mix(2.45, 1, grow), fx: 0.53, fy: mix(0.56, 0.5, grow), angle: -5 * (1 - grow) });
    }
  }

  function inspection(t: number) {
    const enter = phase(t, 0.05, 0.32);
    const grow = phase(t, 0.37, 0.79);
    plate("cafe", retreat(wide, grow), { zoom: 1 + 0.16 * enter, fx: 0.5, fy: 0.59, pitch: grow });
    if (grow > 0) cardPage(shift(card, (1 - grow) * W, 0), true, phase(t, 0.8, 0.97), 0, { skipArt: true });
    if (enter > 0) {
      const a = cardLayout(card.w, card.h).art;
      const r = blend(launch(inset(wide, "right"), "right", enter), shift(a, card.x, card.y), grow);
      plate("inspect", r, { zoom: mix(1.75, 1, grow), angle: 4 * (1 - grow), edge: 2 * (1 - grow) + 0.1 });
    }
  }

  function confirmations(t: number) {
    cardPage(card, true, 1, phase(t, 0.25, 0.75));
  }

  function shutter(t: number) {
    const slip = phase(t, 0.02, 0.3);
    const push = phase(t, 0.3, 0.7);
    const opening = phase(t, 0.61, 0.94);
    if (t < 0.72) cardPage(retreat(card, push), true, 1, 1, { pitch: push });
    if (slip > 0 && opening < 1) {
      const lens = inset(card, "right");
      const size = Math.hypot(W, H) * 1.86;
      const b = blend(launch(lens, "right", slip), rect((W - size) / 2, (H - size) / 2, size, size), push);
      plate("lens", b, { zoom: mix(2.7, 5.3, push), fx: 0.6, fy: 0.55, angle: 5 * (1 - push) });
      ctx.fillStyle = `rgba(21,35,28,${phase(t, 0.47, 0.64)})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (opening > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, Math.max(0.01, Math.hypot(W, H) * 0.52 * opening), 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "#f3eedf";
      ctx.fillRect(0, 0, W, H);
      const b = endPhoto();
      page(
        b,
        mix(-4, -1.4, opening),
        0,
        (w, h) => {
          const m = Math.min(w, h) * 0.038;
          boxPhoto("end", rect(m, m, w - 2 * m, h - 2.75 * m));
        },
        1.6,
      );
      ctx.restore();
    }
  }

  const endPhoto = () => contain(narrow ? 1.02 : 1.5, W * 0.87, H * 0.83);

  const paints = [opening, sellerPage, productMatch, checkout, meetup, inspection, confirmations, shutter];

  function draw(progress: number, now: number, reduced: boolean) {
    const p = clamp(progress, 0, COMIC_LAST);
    const i = Math.min(COMIC_LAST - 1, Math.floor(p));
    const t = p - i;
    if (introStart === null && images.ground?.naturalWidth) introStart = now;
    const intro = reduced || p > 0.02 ? 1 : introStart === null ? 0 : phase(now, introStart, introStart + 960);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (reduced) {
      const pic = (narrow ? phoneStills : stills)[Math.round(p)];
      if (pic.naturalWidth) {
        const r = contain(pic.naturalWidth / pic.naturalHeight, W * 0.94, H * 0.94);
        page(r, 0, 0, (w, h) => ctx.drawImage(pic, 0, 0, w, h));
      }
      return false;
    }
    paints[i](t, intro);
    return intro < 1 && introStart !== null;
  }

  return {
    resize,
    draw,
    ready: () => Boolean(images.ground?.naturalWidth),
    destroy: () => {
      disposed = true;
    },
  };
}
