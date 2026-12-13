export interface Sale {
  sku: string;
  quantity: number;
}

export class InsufficientStockError extends Error {
  constructor(sku: string, requested: number, onHand: number) {
    super(`cannot sell ${requested} ${sku}, only ${onHand} on hand`);
    this.name = 'InsufficientStockError';
  }
}

const LOW_STOCK_AT = 2;

const levels = new Map<string, number>([
  ['MUG', 6],
  ['TEE', 20],
  ['CAP', 8],
  ['POSTER', 10],
]);
const sales: Sale[] = [];
const lowStock = new Set<string>();

export function stockLevel(sku: string): number {
  return levels.get(sku) ?? 0;
}

export function setStockLevel(sku: string, quantity: number): void {
  levels.set(sku, quantity);
  if (quantity > LOW_STOCK_AT) lowStock.delete(sku);
}

export function recordSale(sku: string, quantity: number): void {
  const onHand = stockLevel(sku);
  if (quantity > onHand) throw new InsufficientStockError(sku, quantity, onHand);
  levels.set(sku, onHand - quantity);
  sales.push({ sku, quantity });
  if (onHand - quantity <= LOW_STOCK_AT) lowStock.add(sku);
}

export function lowStockAlerts(): string[] {
  return [...lowStock];
}

export function salesToday(): readonly Sale[] {
  return sales;
}
