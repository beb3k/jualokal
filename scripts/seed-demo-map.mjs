import { createHash } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { deleteApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import sharp from "sharp";

const AUTH_EMULATOR_HOST = process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const FIRESTORE_EMULATOR_HOST =
  process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROJECT_ID = process.env.VITE_FIREBASE_PROJECT_ID || "demo-jualokal";
const PHOTO_DIRECTORY = process.env.JUALOKAL_PHOTO_DIRECTORY || join(homedir(), ".jualokal", "photos");
const LOCAL_PASSWORD = "jualokal-local-123";
const LOCAL_HOST_PATTERN = /^(127\.0\.0\.1|localhost):\d+$/;
const USER_AGENT = "JualokalLocalDemoSeeder/1.0 (https://github.com/beb3k/jualokal; local-dev)";
const EARTH_RADIUS_KM = 6371;

// Target demo discovery center: East/South Jakarta border (-6.31280, 106.86104)
const DEMO_MAP_CENTER = { lat: -6.3128, lng: 106.86104 };

function assertLocalEmulatorTarget() {
  if (process.env.VITE_FIREBASE_USE_EMULATORS === "false") {
    throw new Error(
      "Refusing to run local demo map seed while VITE_FIREBASE_USE_EMULATORS is false.",
    );
  }
  if (
    !LOCAL_HOST_PATTERN.test(AUTH_EMULATOR_HOST) ||
    !LOCAL_HOST_PATTERN.test(FIRESTORE_EMULATOR_HOST)
  ) {
    throw new Error(
      `Refusing to seed non-local emulator hosts (auth=${AUTH_EMULATOR_HOST}, firestore=${FIRESTORE_EMULATOR_HOST}).`,
    );
  }
  if (!PROJECT_ID.startsWith("demo-")) {
    throw new Error(
      `Refusing to run local demo map seed against non-demo project "${PROJECT_ID}". Use a demo-* project with the Firebase Emulator Suite.`,
    );
  }
}

async function assertEmulatorsReachable() {
  const checks = [
    ["Auth", `http://${AUTH_EMULATOR_HOST}/`],
    ["Firestore", `http://${FIRESTORE_EMULATOR_HOST}/`],
  ];
  for (const [label, url] of checks) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(3000) });
    } catch {
      throw new Error(
        `Could not reach the local Firebase ${label} emulator at ${url}. Start it first with: npm run emulators`,
      );
    }
  }
}

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

function toDegrees(rad) {
  return (rad * 180) / Math.PI;
}

function offsetPoint(origin, bearingDegrees, distanceKm) {
  const angular = distanceKm / EARTH_RADIUS_KM;
  const bearing = toRadians(bearingDegrees);
  const lat1 = toRadians(origin.lat);
  const lng1 = toRadians(origin.lng);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) +
      Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
  return {
    lat: Number(toDegrees(lat2).toFixed(6)),
    lng: Number((((toDegrees(lng2) + 540) % 360) - 180).toFixed(6)),
  };
}

function haversineDistanceKm(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

function deterministicUuid(seed) {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Verified CC0 / Public Domain Mark (PDM) photographs gathered via Openverse
// (StockSnap CC0, Rawpixel CC0, Flickr CC0/PDM).
const PD_IMAGES = {
  denim_jacket: [
    "https://live.staticflickr.com/65535/51971258364_42494821c2_b.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIyLTExL2xyL3NtaXRoc25ubWFhaGMyMDA3MzU2MTAwMS1pbWFnZS5qcGc.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/BWPRK5DEF0.jpg",
  ],
  sneakers: [
    "https://cdn.stocksnap.io/img-thumbs/960w/BVJ82E1ILO.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/T2K6CXYMQ4.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvaXMxNDMxNC1pbWFnZS1rd3Z3dXdpZC5qcGc.jpg",
  ],
  flannel_shirt: [
    "https://cdn.stocksnap.io/img-thumbs/960w/381E9A13D0.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTA0L2JzMjQyLWltYWdlLmpwZw.jpg",
  ],
  blue_jeans: [
    "https://cdn.stocksnap.io/img-thumbs/960w/QBSVGRFT2Y.jpg",
    "https://live.staticflickr.com/65535/49056534992_9b2bb716a5_b.jpg",
  ],
  wool_sweater: [
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIyLTA2L3Vwd2s2MTg0NDcwNi13aWtpbWVkaWEtaW1hZ2Uta293cG9ibmMuanBn.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvcHg4MTIzMjUtaW1hZ2Uta3d2eGZvNDcuanBn.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvcHgxMDI2NzYxLWltYWdlLWt3dnk2cm4wLmpwZw.jpg",
  ],
  utility_jacket: [
    "https://live.staticflickr.com/65535/51914848526_fbf72b0b84.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/DK118BUX57.jpg",
  ],
  wristwatch: [
    "https://cdn.stocksnap.io/img-thumbs/960w/IVZDQN85VY.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvZnJlZXJhbmdlcGV4ZWxzMDQwODItaW1hZ2Uta3d5c3Z2MTUuanBn.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvdXB3azYyMjk4ODI3LXdpa2ltZWRpYS1pbWFnZS1rb3dydzc4bi5qcGc.jpg",
  ],
  sunglasses: [
    "https://cdn.stocksnap.io/img-thumbs/960w/YH11VR5GQV.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/EVAARS1W4M.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/1V4XONID9H.jpg",
  ],
  backpack: [
    "https://cdn.stocksnap.io/img-thumbs/960w/7VXPY1OCJK.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvbnMyMTE5MS1pbWFnZS1rd3lydXhxbi5qcGc.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/T11P7UDT61.jpg",
  ],
  wallet: [
    "https://live.staticflickr.com/65535/54291787753_ef409d9ba3_b.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/Y4IBN1USSQ.jpg",
  ],
  cap_beanie: [
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvdXB3azYxODUxNTIzLXdpa2ltZWRpYS1pbWFnZS1rb3drbnlzei5qcGc.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/PAO8SL0NJE.jpg",
  ],
  headphones: [
    "https://cdn.stocksnap.io/img-thumbs/960w/WM2HLLDW0K.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/1Y69ONYCCZ.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/16FDCF0DFC.jpg",
  ],
  camera: [
    "https://cdn.stocksnap.io/img-thumbs/960w/OAIDO9GSRD.jpg",
    "https://live.staticflickr.com/65535/52317983244_b5529e4d57_b.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/6THN4SX8IY.jpg",
  ],
  keyboard: [
    "https://cdn.stocksnap.io/img-thumbs/960w/A28WZDTYEY.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/LPNMGYHXCT.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/VP98M357OV.jpg",
  ],
  mouse: [
    "https://cdn.stocksnap.io/img-thumbs/960w/R66E2T133W.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/UCEBZORVVB.jpg",
  ],
  speaker: [
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTA0L2JzMjY4LWltYWdlLmpwZw.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTA0L2JzMzU2LWltYWdlLmpwZw.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTA0L2JzNDU4LWltYWdlLmpwZw.jpg",
  ],
  gamepad: [
    "https://live.staticflickr.com/65535/51387774388_65b4552be8.jpg",
    "https://live.staticflickr.com/65535/51387527871_437cb5f105.jpg",
  ],
  fiction_books: [
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTAzL2ZsMTQ3OTk1NTk3NTEtaW1hZ2UuanBn.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvZnJib29rc19ib3dsc19zdGlsbF9saWZlLWltYWdlLWt5YmMwYW1iLmpwZw.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvdXB3azYxODA2ODQ5LXdpa2ltZWRpYS1pbWFnZS1rb3dxNDdhNi5qcGc.jpg",
  ],
  cookbooks: [
    "https://live.staticflickr.com/8543/29183443693_b793d66aa8_b.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL3B4ODYzNzUzLWltYWdlLWt3dnhiY3VhLmpwZw.jpg",
  ],
  art_books: [
    "https://cdn.stocksnap.io/img-thumbs/960w/0DS255SCBZ.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/YUHZ0YBXBK.jpg",
    "https://live.staticflickr.com/5489/14586964453_fb93c7b610_b.jpg",
  ],
  notebooks: [
    "https://cdn.stocksnap.io/img-thumbs/960w/13UNSPJHCZ.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/42H3JH8QI5.jpg",
  ],
  history_books: [
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvcHgxNDU2MTc1LWltYWdlLWt3dnh0enF5LWt3dnluaWdwLmpwZw.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL3B4MTQ1NzU3MS1pbWFnZS1rd3Z2c3gzcS5qcGc.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIyLTA1L3B4ODMxNDUzLWltYWdlLWt3dnhmcHRjLmpwZw.jpg",
  ],
  wooden_blocks: [
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvcHgxMzYyMTA0LWltYWdlLWt3dncwOXloLmpwZw.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/R8U6CVZ24Q.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTAzL2ZyYnVpbGRpbmdfYmxvY2tzX2NvbnN0cnVjdGlvbl9wbGF5LWltYWdlLmpwZw.jpg",
  ],
  teddy_bear: [
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL3N2MTk2NDA3LWltYWdlLWt3dnVndTBmLmpwZw.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvZnJ0ZWRkeV9iZWFyX3NhZF9wbGF5dGhpbmctaW1hZ2Uta3ljZjY4azcuanBn.jpg",
  ],
  chess_set: [
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvdXB3azYxNjg0MzczLXdpa2ltZWRpYS1pbWFnZS1rb3dscnl3NS5qcGc.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/NUAITIXILP.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL2ZyY2hlc3Nfcm95YWxfa25pZ2h0X2JsYWNrLWltYWdlLWt5YmUxMnRkLmpwZw.jpg",
  ],
  toy_cars: [
    "https://cdn.stocksnap.io/img-thumbs/960w/9CNXOCMUPN.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/2F0K9XM0NX.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/IYVUDV09UU.jpg",
  ],
  puzzle_cube: [
    "https://live.staticflickr.com/65535/53793065329_5717f5e8e7_b.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/20GVW2WQKZ.jpg",
  ],
  guitar: [
    "https://cdn.stocksnap.io/img-thumbs/960w/6641P5AIIB.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/HP2GGWWPIN.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/LBCPMZCQPT.jpg",
  ],
  art_kit: [
    "https://cdn.stocksnap.io/img-thumbs/960w/ATTVTHA1AW.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/YAPNU6VK1E.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/FH2GACQETE.jpg",
  ],
  dumbbells: [
    "https://cdn.stocksnap.io/img-thumbs/960w/3H89EH3WIJ.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/QP7WI19WFG.jpg",
  ],
  tennis_racket: [
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL3B4ODI2NDU5LWltYWdlLWt3dnV5b3d3LmpwZw.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/8ODE0WIMD9.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/GGQVLCTSWI.jpg",
  ],
  camping_gear: [
    "https://cdn.stocksnap.io/img-thumbs/960w/40ZTQ6FVOF.jpg",
    "https://images.rawpixel.com/editor_1024/czNmcy1wcml2YXRlL3Jhd3BpeGVsX2ltYWdlcy93ZWJzaXRlX2NvbnRlbnQvbHIvbnMyMDQxMy1pbWFnZS1rd3Z5OW83Yi5qcGc.jpg",
  ],
  skateboard: [
    "https://cdn.stocksnap.io/img-thumbs/960w/NLY1KXYHIU.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/E2QYYWE0R0.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/ZSDIHU1HEN.jpg",
  ],
  coffee_press: [
    "https://live.staticflickr.com/65535/52276436445_29bf7f5cd8_b.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9zdGF0aWMvaW1hZ2Uvd2Vic2l0ZS8yMDIyLTA0L2xyL2JzNDE3LWltYWdlLWt3dng1ZTczLmpwZw.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/WDJES619M1.jpg",
  ],
  teapot_kettle: [
    "https://cdn.stocksnap.io/img-thumbs/960w/5811FEC469.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIzLTExL21ldDE5NzYxOC1pbWFnZS5qcGc.jpg",
    "https://images.rawpixel.com/editor_1024/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDIyLTEyL2FpYzIxNjgxMy1pbWFnZS5qcGc.jpg",
  ],
  ceramic_mugs: [
    "https://live.staticflickr.com/65535/53722217170_35af04cf22.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/GGTJLNXNHJ.jpg",
  ],
  desk_lamp: [
    "https://cdn.stocksnap.io/img-thumbs/960w/MCC6WG6ZN5.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/N0ZRKV9CI6.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/EAE5546F86.jpg",
  ],
  skillet_blender: [
    "https://cdn.stocksnap.io/img-thumbs/960w/AWIJ3PXKJE.jpg",
    "https://cdn.stocksnap.io/img-thumbs/960w/XQJXNZULKP.jpg",
  ],
};

// 15 fictional seller accounts placed around DEMO_MAP_CENTER (-6.31280, 106.86104)
// across distances 0.9 km to 8.4 km, each with 2-3 active listings (38 total)
// covering all 7 approved discovery categories.
const DEMO_SELLERS = [
  {
    uid: "demoMapSeller01",
    email: "demo-seller-01@jualokal.test",
    firstName: "Raka",
    lastInitial: "P",
    tier: "trusted",
    area: "Cijantung",
    bearingDeg: 18,
    distanceKm: 1.1,
    markerBearingDeg: 112,
    markerOffsetKm: 0.48,
    provider: "BCA",
    accountLast4: "1101",
    listings: [
      {
        id: "demoMapListing01",
        title: "Vintage Indigo Denim Jacket (Size L)",
        category: "Clothing",
        condition: "Very Good",
        priceIdr: 245000,
        description:
          "Classic medium-weight indigo denim jacket with brass buttons and dual chest pockets. Freshly washed and ready for daily wear.",
        disclosure: "Light natural fade along the cuffs and collar fold; no tears or missing buttons.",
        specifications: "Size L (chest 112 cm, length 66 cm), 100% cotton 12 oz denim.",
        imageKey: "denim_jacket",
      },
      {
        id: "demoMapListing02",
        title: "Over-Ear Studio Monitor Headphones",
        category: "Small electronics",
        condition: "Like New",
        priceIdr: 485000,
        description:
          "Closed-back wired studio headphones with plush ear cushions and balanced acoustic response for editing or casual listening.",
        disclosure: "No defects. Original 3.5 mm cable and 6.35 mm adapter included.",
        specifications: "40 mm drivers, 32 ohm impedance, 1.8 m detachable cable.",
        imageKey: "headphones",
      },
      {
        id: "demoMapListing03",
        title: "Glass French Press Coffee Set (600 ml)",
        category: "Portable household goods",
        condition: "Very Good",
        priceIdr: 135000,
        description:
          "Borosilicate glass French press brewer with stainless steel mesh plunger and matching ceramic serving cup.",
        disclosure: "Fine surface marks on lid chrome; glass carafe is chip-free.",
        specifications: "600 ml capacity, heat-resistant glass, stainless filter mesh.",
        imageKey: "coffee_press",
      },
    ],
  },
  {
    uid: "demoMapSeller02",
    email: "demo-seller-02@jualokal.test",
    firstName: "Nadia",
    lastInitial: "W",
    tier: "trusted",
    area: "Pasar Rebo",
    bearingDeg: 68,
    distanceKm: 2.3,
    markerBearingDeg: 210,
    markerOffsetKm: 0.55,
    provider: "Mandiri",
    accountLast4: "1102",
    listings: [
      {
        id: "demoMapListing04",
        title: "Classic Analog Leather Strap Wristwatch",
        category: "Accessories",
        condition: "Very Good",
        priceIdr: 360000,
        description:
          "Minimalist quartz analog wristwatch with brushed dial and stitched dark leather strap. Fresh battery installed last month.",
        disclosure: "Hairline scuff on caseback; crystal glass has no scratches.",
        specifications: "38 mm stainless case, 20 mm leather strap, 3 ATM splash resistant.",
        imageKey: "wristwatch",
      },
      {
        id: "demoMapListing05",
        title: "Hardcover Classic Fiction Bundle (4 Books)",
        category: "Books",
        condition: "Good",
        priceIdr: 165000,
        description:
          "Set of four well-kept hardcover fiction novels from a smoke-free home bookshelf. Clean pages with no highlighting.",
        disclosure: "Minor shelf wear on dust jacket corners; bindings remain tight.",
        specifications: "4 hardcover volumes, English editions, approx. 1,400 pages combined.",
        imageKey: "fiction_books",
      },
      {
        id: "demoMapListing06",
        title: "Watercolor Paint & Fine Brush Art Kit",
        category: "Hobby equipment",
        condition: "Like New",
        priceIdr: 195000,
        description:
          "Portable artist kit with 24-pan watercolor palette, assorted synthetic brushes, and mixing tray for sketching outdoors.",
        disclosure: "Only 4 pans lightly swatched once; brushes are clean and reshaped.",
        specifications: "24 half-pans, 8 round/flat brushes, metal travel tin.",
        imageKey: "art_kit",
      },
    ],
  },
  {
    uid: "demoMapSeller03",
    email: "demo-seller-03@jualokal.test",
    firstName: "Bagas",
    lastInitial: "H",
    tier: "trusted",
    area: "Ciracas",
    bearingDeg: 112,
    distanceKm: 3.4,
    markerBearingDeg: 280,
    markerOffsetKm: 0.62,
    provider: "BNI",
    accountLast4: "1103",
    listings: [
      {
        id: "demoMapListing07",
        title: "Dreadnought Acoustic Guitar with Gig Bag",
        category: "Hobby equipment",
        condition: "Very Good",
        priceIdr: 890000,
        description:
          "Warm-sounding spruce-top acoustic guitar with low action and fresh phosphor bronze strings. Includes padded shoulder gig bag.",
        disclosure: "Tiny 3 mm finish nick near the lower bout; neck is straight and fret wear is minimal.",
        specifications: "Full-size 41 inch dreadnought, steel strings, die-cast tuners.",
        imageKey: "guitar",
      },
      {
        id: "demoMapListing08",
        title: "Handcrafted Wooden Travel Chess Set",
        category: "Toys",
        condition: "Like New",
        priceIdr: 175000,
        description:
          "Folding hardwood chess board with felted Staunton pieces stored neatly inside the lined interior compartment.",
        disclosure: "Complete 32-piece set with no cracks or missing felts.",
        specifications: "30 x 30 cm open board, king height 6.5 cm, brass latch.",
        imageKey: "chess_set",
      },
      {
        id: "demoMapListing09",
        title: "Mechanical Tactile USB Keyboard",
        category: "Small electronics",
        condition: "Very Good",
        priceIdr: 430000,
        description:
          "Compact tenkeyless mechanical keyboard with brown tactile switches, white LED backlight, and braided USB-C cable.",
        disclosure: "Slight shine on the spacebar keycap; all switches register cleanly.",
        specifications: "87-key TKL layout, tactile brown switches, detachable USB-C.",
        imageKey: "keyboard",
      },
    ],
  },
  {
    uid: "demoMapSeller04",
    email: "demo-seller-04@jualokal.test",
    firstName: "Tania",
    lastInitial: "S",
    tier: "trusted",
    area: "Lenteng Agung",
    bearingDeg: 215,
    distanceKm: 3.2,
    markerBearingDeg: 40,
    markerOffsetKm: 0.5,
    provider: "GoPay",
    accountLast4: "1104",
    listings: [
      {
        id: "demoMapListing10",
        title: "Breathable Mesh Running Sneakers (EU 42)",
        category: "Clothing",
        condition: "Very Good",
        priceIdr: 320000,
        description:
          "Lightweight cushioned running sneakers worn only a few times on indoor treadmill tracks. Clean insoles and outsole tread.",
        disclosure: "Light dust mark along midsole heel; zero sole separation.",
        specifications: "Size EU 42 / 26.5 cm, knit mesh upper, EVA foam midsole.",
        imageKey: "sneakers",
      },
      {
        id: "demoMapListing11",
        title: "Minimalist Everyday Canvas Backpack",
        category: "Accessories",
        condition: "Very Good",
        priceIdr: 230000,
        description:
          "Water-resistant waxed canvas daypack with padded 15-inch laptop sleeve, front organizer zip, and twin bottle pockets.",
        disclosure: "Minor scuff on bottom leather trim; zippers glide smoothly.",
        specifications: "22 L capacity, fits 15 inch laptop, cotton canvas + brass hardware.",
        imageKey: "backpack",
      },
      {
        id: "demoMapListing12",
        title: "Ceramic Teapot & Brewing Pot Set",
        category: "Portable household goods",
        condition: "Like New",
        priceIdr: 185000,
        description:
          "Glazed stoneware teapot with snug lid and dripless spout, ideal for loose-leaf green or jasmine tea sessions.",
        disclosure: "No chips, crazing, or tea stains inside.",
        specifications: "800 ml capacity, high-fire ceramic, hand-wash recommended.",
        imageKey: "teapot_kettle",
      },
    ],
  },
  {
    uid: "demoMapSeller05",
    email: "demo-seller-05@jualokal.test",
    firstName: "Fajar",
    lastInitial: "N",
    tier: "trusted",
    area: "Tanjung Barat",
    bearingDeg: 292,
    distanceKm: 2.6,
    markerBearingDeg: 130,
    markerOffsetKm: 0.58,
    provider: "BCA",
    accountLast4: "1105",
    listings: [
      {
        id: "demoMapListing13",
        title: "Compact Point-and-Shoot Camera with Lens",
        category: "Small electronics",
        condition: "Good",
        priceIdr: 950000,
        description:
          "Travel-friendly compact camera with crisp prime lens, optical viewfinder, wrist strap, and charging battery pack.",
        disclosure: "Light wear on top metal dial; lens glass is fungus-free and shutter works reliably.",
        specifications: "Compact body, rechargeable Li-ion battery, SD card slot.",
        imageKey: "camera",
      },
      {
        id: "demoMapListing14",
        title: "Natural Beechwood Building Blocks (40 pcs)",
        category: "Toys",
        condition: "Very Good",
        priceIdr: 140000,
        description:
          "Smooth sanded wooden blocks in natural and water-based colors with cotton drawstring storage bag.",
        disclosure: "Two blocks show minor corner dings from normal play; all 40 pieces accounted for.",
        specifications: "40 solid wood pieces, non-toxic finish, ages 3+.",
        imageKey: "wooden_blocks",
      },
      {
        id: "demoMapListing15",
        title: "Maple Cruiser Skateboard Complete",
        category: "Hobby equipment",
        condition: "Good",
        priceIdr: 520000,
        description:
          "7-ply maple cruiser skateboard fitted with soft 78A street wheels and smooth ABEC-7 bearings for neighborhood rides.",
        disclosure: "Tail scraping from normal braking; trucks and bearings roll quietly.",
        specifications: "31 x 8.0 inch maple deck, 60 mm 78A urethane wheels.",
        imageKey: "skateboard",
      },
    ],
  },
  {
    uid: "demoMapSeller06",
    email: "demo-seller-06@jualokal.test",
    firstName: "Laras",
    lastInitial: "M",
    tier: "verified",
    area: "Condet",
    bearingDeg: 350,
    distanceKm: 4.1,
    markerBearingDeg: 165,
    markerOffsetKm: 0.6,
    provider: "OVO",
    accountLast4: "1106",
    listings: [
      {
        id: "demoMapListing16",
        title: "Ribbed Knit Wool Sweater (Charcoal)",
        category: "Clothing",
        condition: "Like New",
        priceIdr: 210000,
        description:
          "Soft mid-weight knitted wool-blend sweater suited for cool AC offices or Bandung weekend trips.",
        disclosure: "No pilling, pulls, or stretched neckline.",
        specifications: "Size M/L relaxed fit, 60% merino wool / 40% cotton.",
        imageKey: "wool_sweater",
      },
      {
        id: "demoMapListing17",
        title: "Polarized Aviator Sunglasses with Case",
        category: "Accessories",
        condition: "Like New",
        priceIdr: 180000,
        description:
          "UV400 polarized metal-frame sunglasses with spring hinges, microfiber cloth, and hard protective case.",
        disclosure: "Lenses are spotless with zero coating scratches.",
        specifications: "58 mm lens width, UV400 polarized tint, stainless wire frame.",
        imageKey: "sunglasses",
      },
      {
        id: "demoMapListing18",
        title: "Adjustable Metal Desk Reading Lamp",
        category: "Portable household goods",
        condition: "Very Good",
        priceIdr: 160000,
        description:
          "Swivel-arm desktop study lamp with weighted base and warm 3000K LED bulb included.",
        disclosure: "Small paint speck on the base edge; switch and hinge hold position firmly.",
        specifications: "E27 socket, 7 W warm LED included, 1.5 m power cord.",
        imageKey: "desk_lamp",
      },
    ],
  },
  {
    uid: "demoMapSeller07",
    email: "demo-seller-07@jualokal.test",
    firstName: "Dito",
    lastInitial: "A",
    tier: "verified",
    area: "Cipayung",
    bearingDeg: 95,
    distanceKm: 5.5,
    markerBearingDeg: 270,
    markerOffsetKm: 0.65,
    provider: "BRI",
    accountLast4: "1107",
    listings: [
      {
        id: "demoMapListing19",
        title: "Portable Wireless Bluetooth Speaker",
        category: "Small electronics",
        condition: "Very Good",
        priceIdr: 295000,
        description:
          "Compact fabric-wrapped Bluetooth speaker with punchy midrange, 10-hour battery life, and USB-C charging.",
        disclosure: "Light mark on rubber bottom pad; battery still lasts a full day.",
        specifications: "Bluetooth 5.1, 12 W output, IPX5 splash resistant, USB-C.",
        imageKey: "speaker",
      },
      {
        id: "demoMapListing20",
        title: "Graphite Tennis Racket & Practice Balls",
        category: "Hobby equipment",
        condition: "Very Good",
        priceIdr: 560000,
        description:
          "Lightweight graphite frame tennis racket with fresh overgrip and a sleeve of 3 pressurized practice balls.",
        disclosure: "Minor bumper guard scuffs from court contact; strings have good tension.",
        specifications: "Grip size 4 1/4 (L2), 285 g unstrung, 100 sq in head.",
        imageKey: "tennis_racket",
      },
      {
        id: "demoMapListing21",
        title: "Die-Cast Mini Toy Cars Pack (6 pcs)",
        category: "Toys",
        condition: "Good",
        priceIdr: 115000,
        description:
          "Six 1:64 scale metal die-cast cars with free-rolling axles and vintage rally paintwork.",
        disclosure: "Minor paint chips on two bumpers; all wheels spin straight.",
        specifications: "1:64 die-cast metal + plastic chassis, 6 assorted vehicles.",
        imageKey: "toy_cars",
      },
    ],
  },
  {
    uid: "demoMapSeller08",
    email: "demo-seller-08@jualokal.test",
    firstName: "Putri",
    lastInitial: "K",
    tier: "verified",
    area: "Jagakarsa",
    bearingDeg: 245,
    distanceKm: 5.8,
    markerBearingDeg: 65,
    markerOffsetKm: 0.55,
    provider: "DANA",
    accountLast4: "1108",
    listings: [
      {
        id: "demoMapListing22",
        title: "Architecture & Visual Arts Hardcover Set",
        category: "Books",
        condition: "Very Good",
        priceIdr: 220000,
        description:
          "Three illustrated design and photography reference books with thick matte plates for coffee tables or studio desks.",
        disclosure: "Light rubbing along spine bottoms; interior plates are crisp.",
        specifications: "3 large-format volumes, full-color photography plates.",
        imageKey: "art_books",
      },
      {
        id: "demoMapListing23",
        title: "Modern History & Essays Paperback Set",
        category: "Books",
        condition: "Good",
        priceIdr: 130000,
        description:
          "Curated stack of five readable non-fiction history and cultural essay paperbacks.",
        disclosure: "Gentle spine creases and slight page tanning on two older prints.",
        specifications: "5 trade paperbacks, complete without loose pages.",
        imageKey: "history_books",
      },
      {
        id: "demoMapListing24",
        title: "Cotton Flannel Check Shirt (Size M)",
        category: "Clothing",
        condition: "Very Good",
        priceIdr: 125000,
        description:
          "Brushed cotton plaid button-down shirt that works as an overshirt or tucked casual layer.",
        disclosure: "No stains, holes, or faded buttons.",
        specifications: "Size M (chest 104 cm, length 72 cm), 100% brushed cotton.",
        imageKey: "flannel_shirt",
      },
    ],
  },
  {
    uid: "demoMapSeller09",
    email: "demo-seller-09@jualokal.test",
    firstName: "Rendra",
    lastInitial: "B",
    tier: "verified",
    area: "Kramat Jati",
    bearingDeg: 8,
    distanceKm: 6.2,
    markerBearingDeg: 195,
    markerOffsetKm: 0.6,
    provider: "BCA",
    accountLast4: "1109",
    listings: [
      {
        id: "demoMapListing25",
        title: "Adjustable Cast-Iron Dumbbells (2 x 5 kg)",
        category: "Hobby equipment",
        condition: "Good",
        priceIdr: 310000,
        description:
          "Pair of compact screw-collar dumbbells with removable cast-iron plates for home strength training.",
        disclosure: "Minor cosmetic paint wear on plate rims; threads lock tightly.",
        specifications: "Total 10 kg (2 x 5 kg), knurled steel handles, star-lock collars.",
        imageKey: "dumbbells",
      },
      {
        id: "demoMapListing26",
        title: "Ergonomic Wireless Optical Mouse",
        category: "Small electronics",
        condition: "Like New",
        priceIdr: 185000,
        description:
          "Quiet-click wireless desk mouse with 2.4 GHz USB nano receiver and dual-mode Bluetooth pairing.",
        disclosure: "No defects. Works smoothly on wood and cloth desk mats.",
        specifications: "800–2400 DPI adjustable, AA battery included, USB + Bluetooth.",
        imageKey: "mouse",
      },
    ],
  },
  {
    uid: "demoMapSeller10",
    email: "demo-seller-10@jualokal.test",
    firstName: "Vina",
    lastInitial: "L",
    tier: "verified",
    area: "Cibubur",
    bearingDeg: 136,
    distanceKm: 6.9,
    markerBearingDeg: 315,
    markerOffsetKm: 0.52,
    provider: "Mandiri",
    accountLast4: "1110",
    listings: [
      {
        id: "demoMapListing27",
        title: "Home Cooking & Baking Recipe Book Duo",
        category: "Books",
        condition: "Very Good",
        priceIdr: 145000,
        description:
          "Two illustrated weekday cooking and home pastry recipe books with step-by-step metric measurements.",
        disclosure: "Light bookmark crease on one chapter opener; no kitchen spills.",
        specifications: "2 hardcover recipe books, metric + cup conversions.",
        imageKey: "cookbooks",
      },
      {
        id: "demoMapListing28",
        title: "Handcrafted Ceramic Coffee Mugs (Set of 4)",
        category: "Portable household goods",
        condition: "Like New",
        priceIdr: 120000,
        description:
          "Thick-walled stoneware mugs with comfortable handles that retain coffee heat well.",
        disclosure: "Unused spare set from kitchen cabinet; zero chips or cracks.",
        specifications: "4 mugs, 320 ml each, microwave and dishwasher safe.",
        imageKey: "ceramic_mugs",
      },
    ],
  },
  {
    uid: "demoMapSeller11",
    email: "demo-seller-11@jualokal.test",
    firstName: "Arif",
    lastInitial: "D",
    tier: "verified",
    area: "Cimanggis",
    bearingDeg: 175,
    distanceKm: 7.4,
    markerBearingDeg: 350,
    markerOffsetKm: 0.65,
    provider: "ShopeePay",
    accountLast4: "1111",
    listings: [
      {
        id: "demoMapListing29",
        title: "USB & Wireless Dual-Analog Game Controller",
        category: "Small electronics",
        condition: "Very Good",
        priceIdr: 265000,
        description:
          "Responsive PC and console-compatible gamepad with textured grips, hall-effect triggers, and USB-C charging cable.",
        disclosure: "Zero thumbstick drift; light gloss on A/B buttons.",
        specifications: "2.4 GHz + USB-C wired mode, XInput/DInput, 600 mAh battery.",
        imageKey: "gamepad",
      },
      {
        id: "demoMapListing30",
        title: "Outdoor Hiking Pack & Camping Gear Kit",
        category: "Hobby equipment",
        condition: "Very Good",
        priceIdr: 410000,
        description:
          "Weekend trail kit including compact 30 L hiking pack, rechargeable camp light, and insulated steel flask.",
        disclosure: "Light trail dust on base fabric; all buckles and LED modes work properly.",
        specifications: "30 L nylon pack, 500 ml vacuum steel flask, USB camp lantern.",
        imageKey: "camping_gear",
      },
    ],
  },
  {
    uid: "demoMapSeller12",
    email: "demo-seller-12@jualokal.test",
    firstName: "Sinta",
    lastInitial: "R",
    tier: "basic",
    area: "Pasar Minggu",
    bearingDeg: 325,
    distanceKm: 5.3,
    markerBearingDeg: 145,
    markerOffsetKm: 0.5,
    provider: "GoPay",
    accountLast4: "1112",
    listings: [
      {
        id: "demoMapListing31",
        title: "Dark Wash Slim Fit Denim Jeans (Size 32)",
        category: "Clothing",
        condition: "Very Good",
        priceIdr: 190000,
        description:
          "Clean dark indigo slim-straight jeans with slight stretch for comfortable all-day commuting.",
        disclosure: "Hemmed neatly to 76 cm inseam; no knee thinning or stains.",
        specifications: "Waist 32, inseam 76 cm, 98% cotton / 2% elastane.",
        imageKey: "blue_jeans",
      },
      {
        id: "demoMapListing32",
        title: "Soft Classic Plush Teddy Bear (35 cm)",
        category: "Toys",
        condition: "Like New",
        priceIdr: 85000,
        description:
          "Huggable caramel-brown plush teddy bear kept strictly on a display shelf. Freshly steam-cleaned.",
        disclosure: "No loose seams, odors, or stains.",
        specifications: "35 cm seated height, soft polyester plush, embroidered eyes.",
        imageKey: "teddy_bear",
      },
    ],
  },
  {
    uid: "demoMapSeller13",
    email: "demo-seller-13@jualokal.test",
    firstName: "Gilang",
    lastInitial: "F",
    tier: "basic",
    area: "Ragunan",
    bearingDeg: 274,
    distanceKm: 6.4,
    markerBearingDeg: 85,
    markerOffsetKm: 0.58,
    provider: "BCA",
    accountLast4: "1113",
    listings: [
      {
        id: "demoMapListing33",
        title: "Bifold Genuine Leather Wallet (Chestnut)",
        category: "Accessories",
        condition: "Very Good",
        priceIdr: 175000,
        description:
          "Slim full-grain cowhide bifold wallet with six card slots, dual bill dividers, and hand-burnished edges.",
        disclosure: "Gentle leather patina along the fold; stitching is completely intact.",
        specifications: "11 x 9 cm closed, vegetable-tanned leather, 6 card slots.",
        imageKey: "wallet",
      },
      {
        id: "demoMapListing34",
        title: "3x3 Speed Cube & Puzzle Brain Teaser Duo",
        category: "Toys",
        condition: "Like New",
        priceIdr: 75000,
        description:
          "Stickerless magnetic 3x3 speed cube paired with a classic interlocking puzzle set for desk breaks.",
        disclosure: "Turns smoothly right out of the box; no corner chips.",
        specifications: "56 mm stickerless ABS magnetic speed cube + mini puzzle.",
        imageKey: "puzzle_cube",
      },
    ],
  },
  {
    uid: "demoMapSeller14",
    email: "demo-seller-14@jualokal.test",
    firstName: "Maya",
    lastInitial: "T",
    tier: "basic",
    area: "Pejaten",
    bearingDeg: 312,
    distanceKm: 7.8,
    markerBearingDeg: 132,
    markerOffsetKm: 0.62,
    provider: "OVO",
    accountLast4: "1114",
    listings: [
      {
        id: "demoMapListing35",
        title: "Dotted Hardcover Journals Pack (3 Notebooks)",
        category: "Books",
        condition: "Like New",
        priceIdr: 110000,
        description:
          "Three unused A5 lay-flat hardcover notebooks with 100 gsm cream dotted paper suitable for fountain pens or bullet journaling.",
        disclosure: "Outer paper belly-band removed from one notebook; all pages completely blank.",
        specifications: "3 x A5 (14.8 x 21 cm), 160 pages each, 100 gsm cream dotted.",
        imageKey: "notebooks",
      },
      {
        id: "demoMapListing36",
        title: "Seasoned Cast-Iron Skillet Pan (24 cm)",
        category: "Portable household goods",
        condition: "Good",
        priceIdr: 225000,
        description:
          "Heavy-duty pre-seasoned cast-iron skillet with dual pour spouts for stove, induction, or outdoor camp cooking.",
        disclosure: "Natural cooking patina on cooking surface; flat bottom with no warping or rust.",
        specifications: "24 cm diameter, 2.1 kg cast iron, gas/induction/oven safe.",
        imageKey: "skillet_blender",
      },
    ],
  },
  {
    uid: "demoMapSeller15",
    email: "demo-seller-15@jualokal.test",
    firstName: "Hendra",
    lastInitial: "G",
    tier: "basic",
    area: "Kelapa Dua Depok",
    bearingDeg: 202,
    distanceKm: 7.9,
    markerBearingDeg: 22,
    markerOffsetKm: 0.6,
    provider: "BNI",
    accountLast4: "1115",
    listings: [
      {
        id: "demoMapListing37",
        title: "Waxed Leather Moto Jacket (Size L)",
        category: "Clothing",
        condition: "Good",
        priceIdr: 495000,
        description:
          "Structured zip-front rider jacket with breathable cotton lining and zippered hand pockets.",
        disclosure: "Normal crease lines at the elbows; heavy metal zipper works cleanly.",
        specifications: "Size L (chest 114 cm), supple grained leather, YKK zippers.",
        imageKey: "utility_jacket",
      },
      {
        id: "demoMapListing38",
        title: "Washed Cotton Cap & Travel Hat Pair",
        category: "Accessories",
        condition: "Very Good",
        priceIdr: 95000,
        description:
          "Bundle of two adjustable everyday sun caps in neutral earth tones with brass strap buckles.",
        disclosure: "Freshly hand-washed; no sweatband discoloration.",
        specifications: "One size adjustable (55–60 cm), 100% washed twill cotton.",
        imageKey: "cap_beanie",
      },
    ],
  },
];

async function fileExistsNonEmpty(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function downloadAndSaveWebp(url, photoId, forceRefresh) {
  const dest = join(PHOTO_DIRECTORY, `${photoId}.webp`);
  if (!forceRefresh && (await fileExistsNonEmpty(dest))) {
    return { photoId, status: "cached" };
  }

  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { "User-Agent": USER_AGENT, Accept: "image/*" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      const raw = Buffer.from(await response.arrayBuffer());
      const webp = await sharp(raw, { limitInputPixels: 64_000_000 })
        .autoOrient()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      await writeFile(dest, webp);
      return { photoId, status: "downloaded" };
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Failed to fetch photo ${photoId} (${url}): ${lastError?.message ?? lastError}`);
}

async function runWithConcurrency(items, limit, worker) {
  const results = [];
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()));
  return results;
}

async function upsertAuthUser(auth, uid, email, displayName) {
  try {
    await auth.getUser(uid);
    await auth.updateUser(uid, {
      email,
      password: LOCAL_PASSWORD,
      displayName,
      emailVerified: true,
      disabled: false,
    });
    return "updated";
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
  }

  try {
    const existingByEmail = await auth.getUserByEmail(email);
    await auth.updateUser(existingByEmail.uid, {
      password: LOCAL_PASSWORD,
      displayName,
      emailVerified: true,
      disabled: false,
    });
    return "updated";
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
  }

  await auth.createUser({
    uid,
    email,
    password: LOCAL_PASSWORD,
    displayName,
    emailVerified: true,
  });
  return "created";
}

function buildTierFields(tier, uid) {
  if (tier === "trusted") {
    const partners = [1, 2, 3, 4, 5].map((n) => `${uid}Partner${n}`);
    return {
      identity_verification_status: "verified",
      verification_provider_reference: `local-demo-${uid}`,
      successful_handover_count: 5,
      transaction_partner_count: 5,
      successful_partner_ids: partners,
      qualifying_partner_ids: partners,
      member_tier: "trusted",
    };
  }
  if (tier === "verified") {
    const partners = [1, 2].map((n) => `${uid}Partner${n}`);
    return {
      identity_verification_status: "verified",
      verification_provider_reference: `local-demo-${uid}`,
      successful_handover_count: 2,
      transaction_partner_count: 2,
      successful_partner_ids: partners,
      qualifying_partner_ids: partners,
      member_tier: "verified",
    };
  }
  return {
    identity_verification_status: "unverified",
    verification_provider_reference: null,
    successful_handover_count: 0,
    transaction_partner_count: 0,
    successful_partner_ids: [],
    qualifying_partner_ids: [],
    member_tier: "basic",
  };
}

async function seedDemoMap() {
  assertLocalEmulatorTarget();
  await assertEmulatorsReachable();

  const forceRefreshPhotos = process.argv.includes("--refresh-photos");
  await mkdir(PHOTO_DIRECTORY, { recursive: true });

  // Prepare deterministic photo download tasks across all 38 listings.
  const photoJobs = [];
  for (const seller of DEMO_SELLERS) {
    for (const listing of seller.listings) {
      const urls = PD_IMAGES[listing.imageKey];
      if (!urls || urls.length < 2 || urls.length > 3) {
        throw new Error(`Listing ${listing.id} must have 2 to 3 public-domain images.`);
      }
      urls.forEach((url, index) => {
        photoJobs.push({
          sellerUid: seller.uid,
          listingId: listing.id,
          photoId: deterministicUuid(`jualokal-demo-map-photo:${listing.id}:${index}`),
          url,
        });
      });
    }
  }

  console.log(
    `\nPreparing ${photoJobs.length} public-domain listing photos in ${PHOTO_DIRECTORY}...`,
  );
  const photoResults = await runWithConcurrency(photoJobs, 6, (job) =>
    downloadAndSaveWebp(job.url, job.photoId, forceRefreshPhotos),
  );
  const downloadedCount = photoResults.filter((r) => r.status === "downloaded").length;
  const cachedCount = photoResults.filter((r) => r.status === "cached").length;
  console.log(`Photos ready: ${downloadedCount} downloaded, ${cachedCount} reused from cache.`);

  process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;

  const app = getApps()[0] ?? initializeApp({ projectId: PROJECT_ID });
  try {
    const auth = getAuth(app);
    const db = getFirestore(app);
    const baseCreatedMs = Date.now() - 1000 * 60 * 60 * 48;
    let listingOrder = 0;

    const categoryCounts = {};
    const sellerSummary = [];

    for (const seller of DEMO_SELLERS) {
      const displayName = `${seller.firstName} ${seller.lastInitial}`;
      const authStatus = await upsertAuthUser(auth, seller.uid, seller.email, displayName);

      const homeAnchor = offsetPoint(DEMO_MAP_CENTER, seller.bearingDeg, seller.distanceKm);
      const publicLocation = offsetPoint(homeAnchor, seller.markerBearingDeg, seller.markerOffsetKm);
      const anchorDist = Number(haversineDistanceKm(DEMO_MAP_CENTER, homeAnchor).toFixed(2));
      const markerDist = Number(haversineDistanceKm(DEMO_MAP_CENTER, publicLocation).toFixed(2));

      if (anchorDist > 10 || markerDist > 10) {
        throw new Error(
          `Seller ${seller.uid} exceeded 10 km demo radius (anchor=${anchorDist} km, marker=${markerDist} km).`,
        );
      }

      const tierFields = buildTierFields(seller.tier, seller.uid);
      const profileRef = db.collection("member_profiles").doc(seller.uid);
      const existingProfile = await profileRef.get();
      const isVerified = tierFields.identity_verification_status === "verified";

      await profileRef.set(
        {
          member_id: seller.uid,
          public_first_name: seller.firstName,
          public_last_initial: seller.lastInitial,
          profile_picture_path: null,
          is_admin: false,
          active_strike_count: 0,
          suspended_until_ms: null,
          has_tier_blocker: false,
          is_restricted: false,
          seller_activated: true,
          public_location: publicLocation,
          ...tierFields,
          identity_verified_at: isVerified
            ? existingProfile.get("identity_verified_at") ?? FieldValue.serverTimestamp()
            : null,
          created_at: existingProfile.get("created_at") ?? FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );

      const privateRef = db.collection("seller_private_profiles").doc(seller.uid);
      const existingPrivate = await privateRef.get();
      await privateRef.set(
        {
          member_id: seller.uid,
          home_anchor: homeAnchor,
          home_anchor_address: `Jl. Contoh ${seller.area} No. ${10 + sellerSummary.length}, Jakarta`,
          home_anchor_landmark: `Near ${seller.area} community park (fictional demo seed)`,
          payout_provider: seller.provider,
          payout_account_number: `000000${seller.accountLast4}`,
          payout_account_holder: `${displayName} (Local Demo)`,
          rules_accepted_at:
            existingPrivate.get("rules_accepted_at") ?? FieldValue.serverTimestamp(),
          activated_at: existingPrivate.get("activated_at") ?? FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );

      for (const listing of seller.listings) {
        listingOrder += 1;
        const createdAtMs = baseCreatedMs + listingOrder * 1000 * 60 * 35;
        const createdAt = Timestamp.fromMillis(createdAtMs);
        const urls = PD_IMAGES[listing.imageKey];
        const photoIds = urls.map((_, index) =>
          deterministicUuid(`jualokal-demo-map-photo:${listing.id}:${index}`),
        );

        for (const photoId of photoIds) {
          await db.collection("photos").doc(photoId).set({
            owner: seller.uid,
            purpose: "listing",
            state: "listing",
            listingId: listing.id,
            storage: "local",
            created: createdAtMs,
          });
        }

        await db.collection("listings").doc(listing.id).set({
          seller_id: seller.uid,
          status: "active",
          title: listing.title,
          category: listing.category,
          condition: listing.condition,
          price_idr: listing.priceIdr,
          description: listing.description,
          condition_disclosure: listing.disclosure,
          specifications: listing.specifications,
          public_location: publicLocation,
          photo_ids: photoIds,
          photo_thumbnail_crops: {},
          photo_data_url: null,
          revision: 1,
          hold_until_ms: 0,
          created_at: createdAt,
          updated_at: createdAt,
        });

        categoryCounts[listing.category] = (categoryCounts[listing.category] ?? 0) + 1;
      }

      sellerSummary.push({
        Account: seller.email,
        Name: displayName,
        Tier: seller.tier,
        Area: seller.area,
        DistKm: anchorDist,
        Listings: seller.listings.length,
        Status: authStatus,
      });
    }

    console.log(
      `\nSeeded ${sellerSummary.length} demo accounts (${listingOrder} active listings, ${photoJobs.length} photos) within 10 km of ${DEMO_MAP_CENTER.lat.toFixed(5)}, ${DEMO_MAP_CENTER.lng.toFixed(5)}:\n`,
    );
    console.table(sellerSummary);
    console.log("Category breakdown:");
    console.table(
      Object.entries(categoryCounts).map(([Category, Listings]) => ({ Category, Listings })),
    );
    console.log(
      `Password for all seeded demo accounts: ${LOCAL_PASSWORD}\nSign in at http://localhost:5173/login\n`,
    );
  } finally {
    await deleteApp(app);
  }
}

seedDemoMap().catch((error) => {
  console.error(`\n[seed:demo-map] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
