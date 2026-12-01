import type { DiscoveryCategory } from "./discovery";
import type { MapPoint } from "./map-points";
import type {
  SellerListingCategory,
  SellerListingCondition,
  SellerTier,
} from "./seller-domain";

export const BUYER_DISCOVERY_RADIUS_KM = 10;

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
export type OrderStatus = "awaiting_seller" | "scheduled" | "completed" | "cancelled";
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

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return value === "qris" || value === "virtual_account" || value === "e_wallet";
}

export function formatPaymentMethodLabel(method: PaymentMethod): string {
  if (method === "qris") return "QRIS";
  if (method === "virtual_account") return "Virtual Account";
  return "E-Wallet";
}

export function formatOrderStatusLabel(status: OrderStatus): string {
  if (status === "awaiting_seller") return "Menunggu Konfirmasi Seller";
  if (status === "scheduled") return "Jadwal Ketemuan Disepakati";
  if (status === "completed") return "Selesai";
  return "Dibatalkan";
}

export function formatEscrowStatusLabel(status: EscrowStatus): string {
  if (status === "held") return "Escrow Ditahan Aman";
  if (status === "released") return "Dana Diteruskan ke Seller";
  return "Dana Dikembalikan";
}

export function isActiveOrderStatus(status: OrderStatus): boolean {
  return status === "awaiting_seller" || status === "scheduled";
}

export type BuyerCategoryFilter = DiscoveryCategory;
