// Códigos de Node, PostgreSQL (SQLSTATE), SDK y dominio. Un valor con otra forma puede contener datos.
const safeCode = /^(?:[A-Z][A-Z0-9_]{2,47}|[0-9A-Z]{5}|[a-z][a-z_]{2,47})$/;
const safeName = /^[A-Z][A-Za-z]{2,47}$/;

export type ErrorSummary = {
  type: string;
  code?: string;
  cause?: ErrorSummary;
};

// El mensaje, la pila y los campos de una excepción ajena pueden incluir SQL, URLs, tokens o contenido.
export function describeError(error: unknown, depth = 3): ErrorSummary {
  if (!(error instanceof Error)) return { type: 'NonError' };
  const name = error.constructor.name;
  const code = 'code' in error ? error.code : undefined;
  return {
    type: safeName.test(name) ? name : 'Error',
    ...(typeof code === 'string' && safeCode.test(code) ? { code } : {}),
    ...(error.cause instanceof Error && depth > 1
      ? { cause: describeError(error.cause, depth - 1) }
      : {}),
  };
}
