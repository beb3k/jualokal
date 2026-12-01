import type { DiscoveryCategory } from "./discovery";
import type { MapPoint } from "./map-points";
import type {
  SellerListingCategory,
  SellerListingCondition,
  SellerTier,
} from "./seller-domain";

export const BUYER_DISCOVERY_RADIUS_KM = 10;
export const COD_HANDOVER_MAX_RADIUS_KM = 4;

export const HANDOVER_TIME_SLOTS = [
  "08:00",
  "08:30",
  "09:00",
  "09:30",
  "10:00",
  "10:30",
  "11:00",
  "11:30",
  "12:00",
  "12:30",
  "13:00",
  "13:30",
  "14:00",
  "14:30",
  "15:00",
  "15:30",
  "16:00",
  "16:30",
  "17:00",
  "17:30",
  "18:00",
] as const;

export const PAYMENT_METHODS = [
  {
    id: "qris",
    label: "QRIS",
    description: "Scan instan via mobile banking atau dompet digital.",
  },
  {
    id: "virtual_account",
    label: "Virtual Account",
    description: "Transfer otomatis via BCA, Mandiri, BNI, atau BRI.",
  },
  {
    id: "e_wallet",
    label: "E-Wallet",
    description: "Bayar langsung lewat GoPay, OVO, DANA, atau ShopeePay.",
  },
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["id"];
export type OrderStatus =
  | "awaiting_seller"
  | "handover_scheduled"
  | "completed"
  | "cancelled";
export type EscrowStatus = "held" | "released" | "refunded";

export type NearbyListingItem = {
  id: string;
  sellerId: string;
  sellerPublicIdentity: string;
  sellerTier: SellerTier;
  isOwnListing: boolean;
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  priceIdr: number;
  photoDataUrl: string | null;
  publicLocation: MapPoint;
  distanceKm: number;
  createdAtMs: number;
};

export type SellerMapGroup = {
  sellerId: string;
  sellerPublicIdentity: string;
  sellerTier: SellerTier;
  isOwnSeller: boolean;
  publicLocation: MapPoint;
  distanceKm: number;
  listings: NearbyListingItem[];
};

export type MarketplaceOrderSnapshot = {
  title: string;
  photoDataUrl: string | null;
  priceIdr: number;
  category: SellerListingCategory;
  condition: SellerListingCondition;
};

export type MarketplaceOrderItem = {
  id: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  role: "buyer" | "seller";
  counterpartyName: string;
  listingSnapshot: MarketplaceOrderSnapshot;
  paymentMethod: PaymentMethod;
  escrowStatus: EscrowStatus;
  status: OrderStatus;
  handoverPoint: MapPoint | null;
  handoverAddress: string | null;
  handoverLandmark: string | null;
  handoverTime: string | null;
  acceptedAtMs: number | null;
  completedAtMs: number | null;
  buyerSatisfied: boolean;
  createdAtMs: number;
};

const EARTH_RADIUS_KM = 6371.0088;

export function haversineDistanceKm(a: MapPoint, b: MapPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistanceKm(distanceKm: number): string {
  if (distanceKm < 0.1) return "< 0,1 km";
  return `${distanceKm.toFixed(1).replace(".", ",")} km`;
}

export function groupListingsBySeller(listings: NearbyListingItem[]): SellerMapGroup[] {
  const bySeller = new Map<string, SellerMapGroup>();
  for (const item of listings) {
    const existing = bySeller.get(item.sellerId);
    if (!existing) {
      bySeller.set(item.sellerId, {
        sellerId: item.sellerId,
        sellerPublicIdentity: item.sellerPublicIdentity,
        sellerTier: item.sellerTier,
        isOwnSeller: item.isOwnListing,
        publicLocation: item.publicLocation,
        distanceKm: item.distanceKm,
        listings: [item],
      });
    } else {
      existing.listings.push(item);
      if (item.distanceKm < existing.distanceKm) {
        existing.distanceKm = item.distanceKm;
      }
    }
  }

  return Array.from(bySeller.values()).sort((a, b) => a.distanceKm - b.distanceKm);
}

export function computeSellerTierFromSatisfiedCount(satisfiedCount: number): SellerTier {
  if (satisfiedCount >= 5) return "trusted";
  if (satisfiedCount >= 2) return "verified";
  return "basic";
}

export function isValidHandoverTimeWib(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const totalMinutes = hours * 60 + minutes;
  return totalMinutes >= 8 * 60 && totalMinutes <= 18 * 60;
}

export function normalizeOrderStatus(value: unknown): OrderStatus {
  if (value === "handover_scheduled" || value === "scheduled") return "handover_scheduled";
  if (value === "completed") return "completed";
  if (value === "cancelled") return "cancelled";
  return "awaiting_seller";
}

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return value === "qris" || value === "virtual_account" || value === "e_wallet";
}

export function formatPaymentMethodLabel(method: PaymentMethod): string {
  if (method === "qris") return "QRIS";
  if (method === "virtual_account") return "Virtual Account";
  return "E-Wallet";
}

export function formatOrderStatusLabel(status: OrderStatus): string {
  if (status === "awaiting_seller") return "Menunggu Seller";
  if (status === "handover_scheduled") return "Titik COD Dijadwalkan";
  if (status === "completed") return "Selesai";
  return "Dibatalkan";
}

export function formatEscrowStatusLabel(status: EscrowStatus): string {
  if (status === "held") return "Escrow Ditahan Aman";
  if (status === "released") return "Dana Dicairkan ke Seller";
  return "Dana Dikembalikan";
}

export function isActiveOrderStatus(status: OrderStatus): boolean {
  return status === "awaiting_seller" || status === "handover_scheduled";
}

export type BuyerCategoryFilter = DiscoveryCategory;
