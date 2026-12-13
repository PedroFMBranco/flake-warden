export interface Product {
  sku: string;
  name: string;
  priceCents: number;
  weightGrams: number;
}

const products: readonly Product[] = [
  { sku: 'MUG', name: 'Enamel mug', priceCents: 1200, weightGrams: 350 },
  { sku: 'TEE', name: 'Cotton tee', priceCents: 1800, weightGrams: 200 },
  { sku: 'CAP', name: 'Wool cap', priceCents: 1500, weightGrams: 120 },
  { sku: 'POSTER', name: 'Print poster', priceCents: 900, weightGrams: 300 },
];

export class UnknownProductError extends Error {
  constructor(sku: string) {
    super(`unknown product: ${sku}`);
    this.name = 'UnknownProductError';
  }
}

export function getProduct(sku: string): Product {
  const product = products.find((p) => p.sku === sku);
  if (!product) throw new UnknownProductError(sku);
  return product;
}
