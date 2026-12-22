// El servidor resuelve la identidad del cliente antes de llamar a estas funciones.
type Tenant = { brandId: string; workspaceId: string; integrationKey: string };
type Link = {
  customer: string;
  brandId: string;
  workspaceId: string;
  network: string;
  sessionId: string;
  expiresAt: string;
};
export function connections(origin: string, tenants: Map<string, Tenant>) {
  const pending = new Map<string, Link>();
  const api = new URL(origin);
  if (
    api.protocol !== 'https:' &&
    !['127.0.0.1', 'localhost'].includes(api.hostname)
  )
    throw Error('HTTPS requerido');
  async function call(tenant: Tenant, path: string, body?: object) {
    if (!tenant.integrationKey.startsWith('2p_test_')) throw Error('Solo test');
    const response = await fetch(api.origin + '/v1/' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        authorization: 'Bearer ' + tenant.integrationKey,
        'x-workspace-id': tenant.workspaceId,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error('HTTP ' + response.status);
    return response.json();
  }
  async function start(customer: string, network: string) {
    const t = tenants.get(customer);
    if (!t) throw Error('cliente');
    const r = await call(t, 'accounts/connect', {
      brandId: t.brandId,
      network,
    });
    pending.set(r.id, {
      customer,
      brandId: t.brandId,
      workspaceId: t.workspaceId,
      network,
      sessionId: r.id,
      expiresAt: r.expiresAt,
    });
    return { sessionId: r.id as string, connectUrl: r.connectUrl as string };
  }
  async function finish(customer: string, sessionId: string) {
    const link = pending.get(sessionId),
      t = tenants.get(customer);
    if (
      !link ||
      !t ||
      customer !== link.customer ||
      link.brandId !== t.brandId ||
      link.workspaceId !== t.workspaceId
    )
      throw Error('cliente');
    const r = await call(t, 'connect-sessions/' + sessionId);
    if (r.id !== sessionId || r.status !== 'completed' || !r.accountId)
      throw Error('conexión ' + r.status);
    const a = await call(t, 'accounts/' + r.accountId);
    checkAccount(a, r.accountId, t, link);
    pending.delete(sessionId);
    return a.id as string;
  }
  return { start, finish };
}

function checkAccount(
  a: Record<string, unknown>,
  accountId: string,
  t: Tenant,
  link: Link,
) {
  if (
    a.id !== accountId ||
    a.workspaceId !== t.workspaceId ||
    a.brandId !== t.brandId ||
    a.environment !== 'test' ||
    a.network !== link.network ||
    a.status !== 'active'
  )
    throw Error('cuenta');
}
