// src/lib/stockApi.ts

export type SizeKey =
  'ONESIZE' | 'XXS' | 'XS' | 'S' | 'M' | 'L' | 'XL'
  | 'XXL' | '3XL' | '4XL' | '5XL';

export type Product = {
  id: string;
  name: string;
  price: number;
  totalStock: number;
  image?: string;
  image3d?: string; // HTML embed code for 3D viewer (e.g., Sketchfab iframe)
  mainCategory: string;
  category: string;
  justStock?: string;
  description?: string;
  isReturn?: string; // 'no' or a return category like 'shirt', 'pant', etc.
  colors: Array<{
    id: string;
    name: string;
    code: string;
    images: string[];
    image3d?: string; // per-color 3D embed - /api/stock returns this per color, not just per product
    justStock?: string; // per color (each color is its own article)
    sizes: Array<{
      name: SizeKey;
      stock: number;
      justStock?: string;
    }>;
  }>;
};

type StockResponse =
  | { ok: true; data: Product[] }
  | { ok: false; error: string };

type SkuResponse =
  | { ok: true; data: Product }
  | { ok: false; error: string };

export type PurchaseItem = {
  sku: string;
  size: SizeKey;
  qty: number;
};

const API_BASE = import.meta.env.VITE_API_BASE || '';

/**
 * Fetch all products with their stock
 */
export async function fetchStock(): Promise<Product[]> {
  const url = `${API_BASE}/api/stock`;
  const res = await fetch(url, { cache: 'no-store' });
  console.log(res.body)
  if (!res.ok) throw new Error(`Stock fetch failed: ${res.status}`);
  const json: StockResponse = await res.json();
  console.log(json)

  if (!json.ok) throw new Error((json as { ok: false; error: string }).error);
  return (json as { ok: true; data: Product[] }).data;
}

/**
 * Fetch one product by SKU
 */
export async function fetchSku(sku: string): Promise<Product> {
  const url = `${API_BASE}/api/stock?sku=${encodeURIComponent(sku)}`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`SKU fetch failed: ${res.status}`);
  const json: SkuResponse = await res.json();
  if (!json.ok) throw new Error((json as { ok: false; error: string }).error);
  return (json as { ok: true; data: Product }).data;
}

// src/lib/stockApi.ts (add this)
type CartLine = { sku: string; size: string; qty: number }; // qty user bought

export async function commitStockOnPay(cart: CartLine[]) {
  const API_BASE = import.meta.env.VITE_API_BASE!;
  // Convert purchase quantities to negative deltas
  const items = cart
    .filter(l => l.qty > 0)
    .map(l => ({ sku: l.sku, size: l.size, qty: -Math.abs(l.qty) }));

  if (!items.length) return { ok: true, data: [] };

  const r = await fetch(`${API_BASE}/api/stock-delta`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  if (!r.ok) throw new Error(`stock-delta failed: ${r.status}`);
  return r.json(); // { ok:true, data:[ ... grouped stock ... ] }
}


/**
 * Confirm a purchase (after payment). Backend ensures stock is decremented
 * safely using Apps Script + GAS_TOKEN.
 */
export async function confirmPurchase(
  items: PurchaseItem[],
  orderId: string // unique idempotency key
) {
  const res = await fetch(`${API_BASE}/api/purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, idempotencyKey: orderId }),
  });
  if (!res.ok) throw new Error(`Purchase failed: ${res.status}`);
  return res.json(); // will return { ok:true, data:[...] } from Apps Script
}

export async function fetchCheckoutSession(orderId: string): Promise<any> {
  const url = `${API_BASE}/api/order-status?orderId=${encodeURIComponent(orderId)}`;
  console.log(url)
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Order fetch failed: ${res.status}`);
  const json = await res.json();

  // Normalize to "session-like" object
  if (!json.ok) {
    throw new Error("Order lookup failed");
  }

  if (!json.found) {
    // Stripe equivalent: session still open / pending
    return {
      status: "open",
      payment_status: "unpaid",
    };
  }

  return {
    status: "complete",
    payment_status: json.status === "confirmed" ? "paid" : "unpaid",
    amount_total: json.amount, // cents
    currency: json.currency || "CHF",
    customer_email: json.email || null,
    orderId: json.orderId,
  };
}
