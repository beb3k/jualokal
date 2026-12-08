// Icon geometry (Lucide ISC/MIT) and semantic per-part motion recipes
// Adapted from 21st.dev Animated Icon (000h by Cojeev):
// https://21st.dev/@luv-jeri_c92deb60/components/animated-icon
// Supporting patterns from 21st.dev Log Out Icon (Animate UI):
// https://21st.dev/@skyleen77/components/icons-log-out

export type IconNodeTag =
  | "path"
  | "circle"
  | "rect"
  | "line"
  | "polyline"
  | "polygon"
  | "ellipse";

export type IconNode = {
  tag: IconNodeTag;
  attrs: Record<string, string>;
};

export type IconPartMotion = {
  parts: "glyph" | readonly number[];
  move?: readonly [number, number];
  scale?: readonly [number, number];
  pivot?: readonly [number, number];
  rotate?: number;
  turn?: boolean;
  trace?: boolean;
  opacity?: number;
  delay?: number;
  waves?: number;
};

export type IconRecipe = {
  description: string;
  motions: readonly IconPartMotion[];
};

export const ICON_DATA = {
  "triangle-alert": [
    {
      "tag": "path",
      "attrs": {
        "d": "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 9v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 17h.01"
      }
    }
  ],
  "arrow-down-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "M17 7 7 17"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 17H7V7"
      }
    }
  ],
  "arrow-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "m12 19-7-7 7-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 12H5"
      }
    }
  ],
  "arrow-left-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M8 3 4 7l4 4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 7h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m16 21 4-4-4-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 17H4"
      }
    }
  ],
  "arrow-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m12 5 7 7-7 7"
      }
    }
  ],
  "arrow-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "m5 12 7-7 7 7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 19V5"
      }
    }
  ],
  "arrow-up-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M7 7h10v10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 17 17 7"
      }
    }
  ],
  "calendar": [
    {
      "tag": "path",
      "attrs": {
        "d": "M8 2v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 2v4"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "4",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 10h18"
      }
    }
  ],
  "calendar-days": [
    {
      "tag": "path",
      "attrs": {
        "d": "M8 2v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 2v4"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "4",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 10h18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 14h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 14h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 14h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 18h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 18h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 18h.01"
      }
    }
  ],
  "camera": [
    {
      "tag": "path",
      "attrs": {
        "d": "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "13",
        "r": "3"
      }
    }
  ],
  "check": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 6 9 17l-5-5"
      }
    }
  ],
  "circle-check": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 12 2 2 4-4"
      }
    }
  ],
  "chevron-down": [
    {
      "tag": "path",
      "attrs": {
        "d": "m6 9 6 6 6-6"
      }
    }
  ],
  "chevron-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "m15 18-6-6 6-6"
      }
    }
  ],
  "chevron-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "m9 18 6-6-6-6"
      }
    }
  ],
  "chevron-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "m18 15-6-6-6 6"
      }
    }
  ],
  "clock": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 6v6l4 2"
      }
    }
  ],
  "compass": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"
      }
    }
  ],
  "copy": [
    {
      "tag": "rect",
      "attrs": {
        "width": "14",
        "height": "14",
        "x": "8",
        "y": "8",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"
      }
    }
  ],
  "crosshair": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "22",
        "x2": "18",
        "y1": "12",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "6",
        "x2": "2",
        "y1": "12",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "6",
        "y2": "2"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "22",
        "y2": "18"
      }
    }
  ],
  "handshake": [
    {
      "tag": "path",
      "attrs": {
        "d": "m11 17 2 2a1 1 0 1 0 3-3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21 3 1 11h-2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 4h8"
      }
    }
  ],
  "house": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
      }
    }
  ],
  "image": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "9",
        "r": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"
      }
    }
  ],
  "layers": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"
      }
    }
  ],
  "layout-dashboard": [
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "9",
        "x": "3",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "5",
        "x": "14",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "9",
        "x": "14",
        "y": "12",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "5",
        "x": "3",
        "y": "16",
        "rx": "1"
      }
    }
  ],
  "list": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 5h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 19h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 5h13"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 12h13"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 19h13"
      }
    }
  ],
  "locate-fixed": [
    {
      "tag": "line",
      "attrs": {
        "x1": "2",
        "x2": "5",
        "y1": "12",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "19",
        "x2": "22",
        "y1": "12",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "2",
        "y2": "5"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "19",
        "y2": "22"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "7"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "3"
      }
    }
  ],
  "lock": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "11",
        "x": "3",
        "y": "11",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 11V7a5 5 0 0 1 10 0v4"
      }
    }
  ],
  "log-out": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 17 5-5-5-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12H9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"
      }
    }
  ],
  "map": [
    {
      "tag": "path",
      "attrs": {
        "d": "M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 5.764v15"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 3.236v15"
      }
    }
  ],
  "map-pin": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "10",
        "r": "3"
      }
    }
  ],
  "menu": [
    {
      "tag": "path",
      "attrs": {
        "d": "M4 5h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 12h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 19h16"
      }
    }
  ],
  "message-circle": [
    {
      "tag": "path",
      "attrs": {
        "d": "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"
      }
    }
  ],
  "minus": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    }
  ],
  "moon": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"
      }
    }
  ],
  "ellipsis": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "19",
        "cy": "12",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "5",
        "cy": "12",
        "r": "1"
      }
    }
  ],
  "package": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 22V12"
      }
    },
    {
      "tag": "polyline",
      "attrs": {
        "points": "3.29 7 12 12 20.71 7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m7.5 4.27 9 5.15"
      }
    }
  ],
  "pause": [
    {
      "tag": "rect",
      "attrs": {
        "x": "14",
        "y": "3",
        "width": "5",
        "height": "18",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "5",
        "y": "3",
        "width": "5",
        "height": "18",
        "rx": "1"
      }
    }
  ],
  "play": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"
      }
    }
  ],
  "plus": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 5v14"
      }
    }
  ],
  "refresh-cw": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 3v5h-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 16H3v5"
      }
    }
  ],
  "rotate-ccw": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 3v5h5"
      }
    }
  ],
  "scale": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19 8 3 8a5 5 0 0 1-6 0zV7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m5 8 3 8a5 5 0 0 1-6 0zV7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 21h10"
      }
    }
  ],
  "search": [
    {
      "tag": "path",
      "attrs": {
        "d": "m21 21-4.34-4.34"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "11",
        "cy": "11",
        "r": "8"
      }
    }
  ],
  "settings": [
    {
      "tag": "path",
      "attrs": {
        "d": "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "3"
      }
    }
  ],
  "shield": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
      }
    }
  ],
  "shield-alert": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 8v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 16h.01"
      }
    }
  ],
  "shield-check": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 12 2 2 4-4"
      }
    }
  ],
  "shopping-bag": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 10a4 4 0 0 1-8 0"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3.103 6.034h17.794"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z"
      }
    }
  ],
  "sparkles": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 2v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M22 4h-4"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "4",
        "cy": "20",
        "r": "2"
      }
    }
  ],
  "store": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"
      }
    }
  ],
  "trash-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 11v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 11v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 6h18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
      }
    }
  ],
  "user-check": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 11 2 2 4-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "7",
        "r": "4"
      }
    }
  ],
  "user-x": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "7",
        "r": "4"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "17",
        "x2": "22",
        "y1": "8",
        "y2": "13"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "22",
        "x2": "17",
        "y1": "8",
        "y2": "13"
      }
    }
  ],
  "x": [
    {
      "tag": "path",
      "attrs": {
        "d": "M18 6 6 18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m6 6 12 12"
      }
    }
  ]
} as const satisfies Record<string, readonly IconNode[]>;

export type AnimatedIconName = keyof typeof ICON_DATA;

export const ICON_RECIPES: Record<AnimatedIconName, IconRecipe> = {
  "arrow-down-left": {
    "description": "The glyph travels down-left and settles back.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          -2.2,
          2.2
        ]
      }
    ]
  },
  "arrow-left": {
    "description": "The glyph travels left and settles back.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          -2.5,
          0
        ]
      }
    ]
  },
  "arrow-left-right": {
    "description": "The upper arrow slides left while the lower arrow slides right.",
    "motions": [
      {
        "parts": [
          0,
          1
        ],
        "move": [
          -2,
          0
        ]
      },
      {
        "parts": [
          2,
          3
        ],
        "move": [
          2,
          0
        ],
        "delay": 0.08
      }
    ]
  },
  "arrow-right": {
    "description": "The glyph travels right and settles back.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          2.5,
          0
        ]
      }
    ]
  },
  "arrow-up": {
    "description": "The glyph travels upward and settles back.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          0,
          -2.5
        ]
      }
    ]
  },
  "arrow-up-right": {
    "description": "The glyph travels up-right and settles back.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          2.2,
          -2.2
        ]
      }
    ]
  },
  "calendar": {
    "description": "The binder rings press into the stationary calendar page.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          0,
          1
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          1
        ],
        "delay": 0.12
      }
    ]
  },
  "calendar-days": {
    "description": "The binder rings press down while day markers ripple across the grid.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          0,
          1
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          1
        ],
        "delay": 0.1
      },
      {
        "parts": [
          4,
          5,
          6
        ],
        "move": [
          0,
          -0.7
        ],
        "delay": 0.12
      },
      {
        "parts": [
          7,
          8,
          9
        ],
        "move": [
          0,
          -0.7
        ],
        "delay": 0.22
      }
    ]
  },
  "camera": {
    "description": "The camera lens closes and reopens like a shutter.",
    "motions": [
      {
        "parts": [
          1
        ],
        "scale": [
          0,
          -0.82
        ],
        "pivot": [
          12,
          13
        ]
      }
    ]
  },
  "check": {
    "description": "The checkmark draws from start to finish.",
    "motions": [
      {
        "parts": [
          0
        ],
        "trace": true
      }
    ]
  },
  "chevron-down": {
    "description": "The chevron nudges downward and returns.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          0,
          2.4
        ]
      }
    ]
  },
  "chevron-left": {
    "description": "The chevron nudges left and returns.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          -2.4,
          0
        ]
      }
    ]
  },
  "chevron-right": {
    "description": "The chevron nudges right and returns.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          2.4,
          0
        ]
      }
    ]
  },
  "chevron-up": {
    "description": "The chevron nudges upward and returns.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          0,
          -2.4
        ]
      }
    ]
  },
  "circle-check": {
    "description": "The checkmark draws cleanly inside the stationary ring.",
    "motions": [
      {
        "parts": [
          1
        ],
        "trace": true
      }
    ]
  },
  "clock": {
    "description": "The hands complete one sweep inside the stationary clock face.",
    "motions": [
      {
        "parts": [
          1
        ],
        "rotate": 360,
        "turn": true
      }
    ]
  },
  "compass": {
    "description": "The compass needle oscillates to find north inside its fixed dial.",
    "motions": [
      {
        "parts": [
          1
        ],
        "rotate": 28,
        "pivot": [
          12,
          12
        ],
        "waves": 2
      }
    ]
  },
  "copy": {
    "description": "The foreground sheet lifts slightly over the base page.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          1.3,
          1.3
        ]
      }
    ]
  },
  "crosshair": {
    "description": "The four reticle ticks tighten toward the target center.",
    "motions": [
      {
        "parts": [
          1
        ],
        "move": [
          -1.2,
          0
        ]
      },
      {
        "parts": [
          2
        ],
        "move": [
          1.2,
          0
        ]
      },
      {
        "parts": [
          3
        ],
        "move": [
          0,
          1.2
        ]
      },
      {
        "parts": [
          4
        ],
        "move": [
          0,
          -1.2
        ]
      }
    ]
  },
  "ellipsis": {
    "description": "The three continuation dots lift left to right.",
    "motions": [
      {
        "parts": [
          2
        ],
        "move": [
          0,
          -1.5
        ]
      },
      {
        "parts": [
          0
        ],
        "move": [
          0,
          -1.5
        ],
        "delay": 0.1
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -1.5
        ],
        "delay": 0.2
      }
    ]
  },
  "handshake": {
    "description": "The clasped hands give a brief, confident handshake.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          0,
          1.2
        ],
        "rotate": 4,
        "pivot": [
          12,
          12
        ],
        "waves": 2
      }
    ]
  },
  "house": {
    "description": "The doorway opens around its left hinge inside the fixed house.",
    "motions": [
      {
        "parts": [
          0
        ],
        "scale": [
          -0.25,
          0
        ],
        "pivot": [
          9,
          21
        ]
      }
    ]
  },
  "image": {
    "description": "The landscape traces inside the fixed picture frame as its sun rises.",
    "motions": [
      {
        "parts": [
          2
        ],
        "trace": true
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -1
        ]
      }
    ]
  },
  "layers": {
    "description": "Stacked layers separate gently and settle back together.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          0,
          -1.3
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -0.3
        ],
        "delay": 0.08
      },
      {
        "parts": [
          2
        ],
        "move": [
          0,
          0.9
        ],
        "delay": 0.14
      }
    ]
  },
  "layout-dashboard": {
    "description": "Dashboard tiles settle into place in a clockwise sequence.",
    "motions": [
      {
        "parts": [
          0
        ],
        "scale": [
          -0.12,
          -0.12
        ],
        "pivot": [
          6.5,
          7.5
        ],
        "delay": 0
      },
      {
        "parts": [
          1
        ],
        "scale": [
          -0.12,
          -0.12
        ],
        "pivot": [
          17.5,
          5.5
        ],
        "delay": 0.08
      },
      {
        "parts": [
          2
        ],
        "scale": [
          -0.12,
          -0.12
        ],
        "pivot": [
          17.5,
          16.5
        ],
        "delay": 0.16
      },
      {
        "parts": [
          3
        ],
        "scale": [
          -0.12,
          -0.12
        ],
        "pivot": [
          6.5,
          18.5
        ],
        "delay": 0.24
      }
    ]
  },
  "list": {
    "description": "List lines draw in sequence from top to bottom.",
    "motions": [
      {
        "parts": [
          3
        ],
        "trace": true
      },
      {
        "parts": [
          4
        ],
        "trace": true,
        "delay": 0.1
      },
      {
        "parts": [
          5
        ],
        "trace": true,
        "delay": 0.2
      }
    ]
  },
  "locate-fixed": {
    "description": "Cardinal ticks lock inward while the center beacon pulses.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          1.1,
          0
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          -1.1,
          0
        ]
      },
      {
        "parts": [
          2
        ],
        "move": [
          0,
          1.1
        ]
      },
      {
        "parts": [
          3
        ],
        "move": [
          0,
          -1.1
        ]
      },
      {
        "parts": [
          5
        ],
        "scale": [
          0.22,
          0.22
        ],
        "pivot": [
          12,
          12
        ],
        "delay": 0.08
      }
    ]
  },
  "lock": {
    "description": "The shackle lifts above the fixed lock body and closes.",
    "motions": [
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -1.4
        ]
      }
    ]
  },
  "log-out": {
    "description": "The arrow exits outward through the stationary doorway.",
    "motions": [
      {
        "parts": [
          0,
          1
        ],
        "move": [
          2.2,
          0
        ]
      }
    ]
  },
  "map": {
    "description": "The folded map breathes open while its fold lines trace.",
    "motions": [
      {
        "parts": "glyph",
        "scale": [
          0.06,
          -0.02
        ],
        "pivot": [
          12,
          12
        ]
      },
      {
        "parts": [
          1
        ],
        "trace": true
      },
      {
        "parts": [
          2
        ],
        "trace": true,
        "delay": 0.1
      }
    ]
  },
  "map-pin": {
    "description": "The location pin lifts slightly and settles onto its point while the center pulses.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          0,
          -2.1
        ]
      },
      {
        "parts": [
          1
        ],
        "scale": [
          0.18,
          0.18
        ],
        "pivot": [
          12,
          10
        ],
        "delay": 0.06
      }
    ]
  },
  "menu": {
    "description": "Menu strokes slide outward in a short top-to-bottom sequence.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          -1.5,
          0
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          -1.5,
          0
        ],
        "delay": 0.09
      },
      {
        "parts": [
          2
        ],
        "move": [
          -1.5,
          0
        ],
        "delay": 0.18
      }
    ]
  },
  "message-circle": {
    "description": "The message bubble grows gently from its anchored tail.",
    "motions": [
      {
        "parts": "glyph",
        "scale": [
          0.09,
          0.09
        ],
        "pivot": [
          3,
          21
        ]
      }
    ]
  },
  "minus": {
    "description": "The minus stroke draws cleanly across its center.",
    "motions": [
      {
        "parts": [
          0
        ],
        "trace": true
      }
    ]
  },
  "moon": {
    "description": "The crescent rocks gently around its lower tip.",
    "motions": [
      {
        "parts": "glyph",
        "rotate": -8,
        "pivot": [
          7,
          19
        ]
      }
    ]
  },
  "package": {
    "description": "The tape seam draws across the closed package.",
    "motions": [
      {
        "parts": [
          3
        ],
        "trace": true
      }
    ]
  },
  "pause": {
    "description": "The two pause bars draw inward toward a held center.",
    "motions": [
      {
        "parts": [
          0
        ],
        "move": [
          -1.2,
          0
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          1.2,
          0
        ]
      }
    ]
  },
  "play": {
    "description": "The play triangle presses forward and returns to rest.",
    "motions": [
      {
        "parts": "glyph",
        "move": [
          1.4,
          0
        ],
        "scale": [
          -0.07,
          -0.07
        ]
      }
    ]
  },
  "plus": {
    "description": "The plus rotates a crisp quarter turn.",
    "motions": [
      {
        "parts": "glyph",
        "rotate": 90,
        "turn": true,
        "pivot": [
          12,
          12
        ]
      }
    ]
  },
  "refresh-cw": {
    "description": "The circular arrows complete a crisp clockwise turn.",
    "motions": [
      {
        "parts": "glyph",
        "rotate": 360,
        "turn": true,
        "pivot": [
          12,
          12
        ]
      }
    ]
  },
  "rotate-ccw": {
    "description": "The undo arrow completes a crisp counter-clockwise turn.",
    "motions": [
      {
        "parts": "glyph",
        "rotate": -360,
        "turn": true,
        "pivot": [
          12,
          12
        ]
      }
    ]
  },
  "scale": {
    "description": "The balance beam and pans tilt smoothly and return to level.",
    "motions": [
      {
        "parts": [
          1,
          2,
          3
        ],
        "rotate": 8,
        "pivot": [
          12,
          6
        ],
        "waves": 3
      }
    ]
  },
  "search": {
    "description": "The magnifying lens enlarges gently around its focal center.",
    "motions": [
      {
        "parts": [
          1
        ],
        "scale": [
          0.09,
          0.09
        ],
        "pivot": [
          11,
          11
        ]
      }
    ]
  },
  "settings": {
    "description": "The gear rotates smoothly by one tooth.",
    "motions": [
      {
        "parts": [
          0
        ],
        "rotate": 60,
        "turn": true,
        "pivot": [
          12,
          12
        ]
      }
    ]
  },
  "shield": {
    "description": "The shield braces wider around its guarded center.",
    "motions": [
      {
        "parts": "glyph",
        "scale": [
          0.07,
          -0.03
        ],
        "pivot": [
          12,
          12
        ]
      }
    ]
  },
  "shield-alert": {
    "description": "The shield braces while the exclamation mark pops upward.",
    "motions": [
      {
        "parts": [
          0
        ],
        "scale": [
          0.05,
          -0.02
        ],
        "pivot": [
          12,
          12
        ]
      },
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -1.2
        ]
      },
      {
        "parts": [
          2
        ],
        "move": [
          0,
          -0.5
        ],
        "delay": 0.08
      }
    ]
  },
  "shield-check": {
    "description": "The shield braces while its verification checkmark draws in.",
    "motions": [
      {
        "parts": [
          0
        ],
        "scale": [
          0.05,
          -0.02
        ],
        "pivot": [
          12,
          12
        ]
      },
      {
        "parts": [
          1
        ],
        "trace": true,
        "delay": 0.05
      }
    ]
  },
  "shopping-bag": {
    "description": "The shopping bag sways lightly from its handle.",
    "motions": [
      {
        "parts": "glyph",
        "rotate": 7,
        "pivot": [
          12,
          5
        ],
        "waves": 2
      },
      {
        "parts": [
          0
        ],
        "move": [
          0,
          -0.7
        ]
      }
    ]
  },
  "sparkles": {
    "description": "The accent sparkles twinkle around the main star in sequence.",
    "motions": [
      {
        "parts": [
          1,
          2
        ],
        "scale": [
          0.22,
          0.22
        ],
        "pivot": [
          20,
          4
        ]
      },
      {
        "parts": [
          3
        ],
        "scale": [
          0.2,
          0.2
        ],
        "pivot": [
          4,
          20
        ],
        "delay": 0.18
      }
    ]
  },
  "store": {
    "description": "The storefront awning lifts slightly as the doorway opens.",
    "motions": [
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -0.9
        ]
      },
      {
        "parts": [
          0
        ],
        "scale": [
          -0.22,
          0
        ],
        "pivot": [
          9,
          21
        ],
        "delay": 0.08
      }
    ]
  },
  "trash-2": {
    "description": "The bin lid lifts and tilts open above the stationary body.",
    "motions": [
      {
        "parts": [
          3,
          4
        ],
        "move": [
          0,
          -1.5
        ],
        "rotate": -12,
        "pivot": [
          6,
          6
        ]
      }
    ]
  },
  "triangle-alert": {
    "description": "The warning exclamation lifts inside the stationary triangle.",
    "motions": [
      {
        "parts": [
          1
        ],
        "move": [
          0,
          -1.2
        ]
      },
      {
        "parts": [
          2
        ],
        "move": [
          0,
          -0.5
        ],
        "delay": 0.06
      }
    ]
  },
  "user-check": {
    "description": "The verification checkmark draws beside a nodding profile.",
    "motions": [
      {
        "parts": [
          0
        ],
        "trace": true
      },
      {
        "parts": [
          2
        ],
        "move": [
          0,
          0.7
        ],
        "delay": 0.06
      }
    ]
  },
  "user-x": {
    "description": "The removal cross traces cleanly beside the profile.",
    "motions": [
      {
        "parts": [
          2
        ],
        "trace": true
      },
      {
        "parts": [
          3
        ],
        "trace": true,
        "delay": 0.12
      }
    ]
  },
  "x": {
    "description": "The dismissal cross contracts slightly and springs back.",
    "motions": [
      {
        "parts": "glyph",
        "scale": [
          -0.12,
          -0.12
        ],
        "pivot": [
          12,
          12
        ]
      }
    ]
  }
};
