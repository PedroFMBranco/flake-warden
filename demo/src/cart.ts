import { getProduct } from './catalog.ts';

export interface CartLine {
  sku: string;
  quantity: number;
}

const discountPercentByCode: Record<string, number> = {
  WELCOME10: 10,
  STAFF25: 25,
};

export class InvalidDiscountError extends Error {
  constructor(code: string) {
    super(`invalid discount code: ${code}`);
    this.name = 'InvalidDiscountError';
  }
}

export class Cart {
  readonly lines: CartLine[] = [];
  private discountPercent = 0;

  add(sku: string, quantity = 1): this {
    getProduct(sku);
    const line = this.lines.find((l) => l.sku === sku);
    if (line) line.quantity += quantity;
    else this.lines.push({ sku, quantity });
    return this;
  }

  remove(sku: string): this {
    const index = this.lines.findIndex((l) => l.sku === sku);
    if (index >= 0) this.lines.splice(index, 1);
    return this;
  }

  applyDiscount(code: string): this {
    const percent = discountPercentByCode[code];
    if (percent === undefined) throw new InvalidDiscountError(code);
    this.discountPercent = percent;
    return this;
  }

  subtotalCents(): number {
    return this.lines.reduce((sum, l) => sum + getProduct(l.sku).priceCents * l.quantity, 0);
  }

  totalCents(): number {
    const subtotal = this.subtotalCents();
    return subtotal - Math.round((subtotal * this.discountPercent) / 100);
  }
}
