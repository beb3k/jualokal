// Drop-in animated icon replacements for all Lucide icons used in Jualokal.
// Powered by 21st.dev Animated Icon (000h by Cojeev):
// https://21st.dev/@luv-jeri_c92deb60/components/animated-icon
import type { ComponentType } from "react";

import { AnimatedIcon, type AnimatedIconProps } from "./animated-icon";
import type { AnimatedIconName } from "./animated-icon-data";

export type JualokalIconProps = Omit<AnimatedIconProps, "name">;
export type AnimatedIconComponent = ComponentType<JualokalIconProps>;

function createAnimatedIcon(
  name: AnimatedIconName,
  displayName: string,
): AnimatedIconComponent {
  function IconComponent(props: JualokalIconProps) {
    return <AnimatedIcon name={name} {...props} />;
  }
  IconComponent.displayName = `Animated${displayName}`;
  return IconComponent;
}

export const AlertTriangle = createAnimatedIcon("triangle-alert", "AlertTriangle");
export const ArrowDownLeft = createAnimatedIcon("arrow-down-left", "ArrowDownLeft");
export const ArrowLeft = createAnimatedIcon("arrow-left", "ArrowLeft");
export const ArrowLeftRight = createAnimatedIcon("arrow-left-right", "ArrowLeftRight");
export const ArrowRight = createAnimatedIcon("arrow-right", "ArrowRight");
export const ArrowUp = createAnimatedIcon("arrow-up", "ArrowUp");
export const ArrowUpRight = createAnimatedIcon("arrow-up-right", "ArrowUpRight");
export const Calendar = createAnimatedIcon("calendar", "Calendar");
export const CalendarDays = createAnimatedIcon("calendar-days", "CalendarDays");
export const Camera = createAnimatedIcon("camera", "Camera");
export const Check = createAnimatedIcon("check", "Check");
export const CheckCircle2 = createAnimatedIcon("circle-check", "CheckCircle2");
export const ChevronDown = createAnimatedIcon("chevron-down", "ChevronDown");
export const ChevronLeft = createAnimatedIcon("chevron-left", "ChevronLeft");
export const ChevronRight = createAnimatedIcon("chevron-right", "ChevronRight");
export const ChevronUp = createAnimatedIcon("chevron-up", "ChevronUp");
export const Clock = createAnimatedIcon("clock", "Clock");
export const Compass = createAnimatedIcon("compass", "Compass");
export const Copy = createAnimatedIcon("copy", "Copy");
export const Crosshair = createAnimatedIcon("crosshair", "Crosshair");
export const Handshake = createAnimatedIcon("handshake", "Handshake");
export const Home = createAnimatedIcon("house", "Home");
export const ImageIcon = createAnimatedIcon("image", "ImageIcon");
export const Layers = createAnimatedIcon("layers", "Layers");
export const LayoutDashboard = createAnimatedIcon("layout-dashboard", "LayoutDashboard");
export const List = createAnimatedIcon("list", "List");
export const LocateFixed = createAnimatedIcon("locate-fixed", "LocateFixed");
export const Lock = createAnimatedIcon("lock", "Lock");
export const LogOut = createAnimatedIcon("log-out", "LogOut");
export const Map = createAnimatedIcon("map", "Map");
export const MapPin = createAnimatedIcon("map-pin", "MapPin");
export const Menu = createAnimatedIcon("menu", "Menu");
export const MessageCircle = createAnimatedIcon("message-circle", "MessageCircle");
export const Minus = createAnimatedIcon("minus", "Minus");
export const Moon = createAnimatedIcon("moon", "Moon");
export const MoreHorizontal = createAnimatedIcon("ellipsis", "MoreHorizontal");
export const Package = createAnimatedIcon("package", "Package");
export const Pause = createAnimatedIcon("pause", "Pause");
export const Play = createAnimatedIcon("play", "Play");
export const Plus = createAnimatedIcon("plus", "Plus");
export const RefreshCw = createAnimatedIcon("refresh-cw", "RefreshCw");
export const RotateCcw = createAnimatedIcon("rotate-ccw", "RotateCcw");
export const Scale = createAnimatedIcon("scale", "Scale");
export const Search = createAnimatedIcon("search", "Search");
export const Settings = createAnimatedIcon("settings", "Settings");
export const Shield = createAnimatedIcon("shield", "Shield");
export const ShieldAlert = createAnimatedIcon("shield-alert", "ShieldAlert");
export const ShieldCheck = createAnimatedIcon("shield-check", "ShieldCheck");
export const ShoppingBag = createAnimatedIcon("shopping-bag", "ShoppingBag");
export const Sparkles = createAnimatedIcon("sparkles", "Sparkles");
export const Store = createAnimatedIcon("store", "Store");
export const Trash2 = createAnimatedIcon("trash-2", "Trash2");
export const UserCheck = createAnimatedIcon("user-check", "UserCheck");
export const UserX = createAnimatedIcon("user-x", "UserX");
export const X = createAnimatedIcon("x", "X");

export { AnimatedIcon, type AnimatedIconProps } from "./animated-icon";
export { IconSwap, IconSwapItem } from "./icon-swap";
export { MenuToggleIcon, type MenuToggleIconProps } from "./menu-toggle-icon";
