const generatedSkuPattern = /^(PRD-[0-9A-F]{8})-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

// A missing catalogue SKU is stored as PRD- followed by a UUID.
export function generatedSkuPrefix(sku) {
  return typeof sku === 'string' ? generatedSkuPattern.exec(sku)?.[1] : undefined;
}
