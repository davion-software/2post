// Tarifas en millonésimas de USD. Cambiar un importe exige otra versión.
// Coste del proveedor según https://docs.x.com/x-api/getting-started/pricing
export const xPricing = {
  version: 'x-1',
  verifiedAt: '2026-12-24',
  customer: { without_url: 20000, with_url: 250000 },
  provider: {
    without_url: 15000,
    with_url: 200000,
    altText: 5000,
    userRead: 10000,
  },
};
export type CostClass = keyof typeof xPricing.customer;
type Priced = {
  costClass?: string;
  content: { media: { altText?: string }[] };
};
// Estimación de un intento. X cobra también el texto alternativo.
export function providerCost(t: Priced) {
  const create =
    t.costClass === 'without_url'
      ? xPricing.provider.without_url
      : xPricing.provider.with_url;
  return create + (t.content.media[0]?.altText ? xPricing.provider.altText : 0);
}
