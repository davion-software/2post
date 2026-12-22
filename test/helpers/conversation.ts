import { randomUUID } from 'node:crypto';

type Brand = { id: string; name: string; workspaceId: string };
type Account = {
  id: string;
  status: string;
  network: string;
  isDefault: boolean;
};
type Command = {
  author?: string;
  text: string;
  mode: 'final' | 'compose' | 'draft';
  networks: string[] | 'all';
  at?: { scheduledAt: string; timeZone: string };
};
type Content = { text: string };
type Plan = {
  brand: Brand;
  environment: 'test';
  content: Content;
  targets: { accountId: string }[];
  at?: Command['at'];
};
type Question = {
  kind: 'choose';
  question: 'brand' | 'unauthorized' | 'account' | 'coverage' | 'blocked';
  options: string[];
};
type Draft = { kind: 'draft'; plan: Plan; postId: string; version: number };
type Delivery =
  | {
      kind: 'accepted';
      postId: string;
      publications: { id: string; accountId: string }[];
    }
  | { kind: 'approval'; approvalId: string };
type Client = {
  record: (decision: string) => void;
  ok: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
};
type Outcome = Question | Draft | Delivery;
type Network = { network: string; availability: string };
function choose(
  question: Question['question'],
  options: string[] = [],
): Question {
  return { kind: 'choose', question, options };
}
function select(
  accounts: Account[],
  catalog: Network[],
  requested: Command['networks'],
) {
  const networks =
    requested === 'all'
      ? [...new Set(accounts.map((a) => a.network))]
      : requested;
  const targets: { accountId: string }[] = [];
  for (const network of networks) {
    const candidates = accounts.filter(
      (a) => a.network === network && a.status === 'active',
    );
    const selected = candidates.find((a) => a.isDefault);
    if (!selected && candidates.length)
      return choose(
        'account',
        candidates.map((a) => a.id),
      );
    if (
      selected &&
      catalog.some(
        (n) => n.network === network && n.availability === 'test_only',
      )
    )
      targets.push({ accountId: selected.id });
  }
  if (
    requested === 'all' ||
    !targets.length ||
    targets.length !== networks.length
  )
    return choose(
      'coverage',
      targets.map((t) => t.accountId),
    );
  return { kind: 'selected' as const, targets };
}
async function send(
  client: Client,
  plan: Plan,
  draft?: Draft,
): Promise<Outcome> {
  const { brand, content, targets, at } = plan;
  const scope = { workspaceId: brand.workspaceId };
  const input = {
    ...scope,
    ...at,
    targets,
    ...(draft
      ? { postId: draft.postId, postVersion: draft.version }
      : { brandId: brand.id, content }),
  };
  const report = await client.ok<{
    decision: string;
    targets: { accountId: string; autonomy: string; errors: unknown[] }[];
  }>('validate_post', input);
  if (report.decision === 'blocked')
    return choose(
      'blocked',
      report.targets
        .filter((t) => !t.errors.length && t.autonomy !== 'draft_only')
        .map((t) => t.accountId),
    );
  const tool = draft ? (at ? 'schedule_post' : 'publish_post') : 'publish';
  const receipt = await client.ok<
    | { approvalId: string }
    | { postId: string; publications: { id: string; accountId: string }[] }
  >(tool, { ...input, idempotencyKey: randomUUID() });
  if ('approvalId' in receipt)
    return { kind: 'approval', approvalId: receipt.approvalId };
  return {
    kind: 'accepted',
    postId: receipt.postId,
    publications: receipt.publications,
  };
}
const prompts: Record<Question['question'], string> = {
  brand: '¿Qué marca publica?',
  unauthorized: 'Marca fuera del alcance autorizado.',
  account: '¿Qué cuenta quieres usar?',
  coverage: '¿Qué destinos disponibles quieres incluir?',
  blocked: '¿Quieres cambiar el contenido o los destinos bloqueados?',
};
export async function task(client: Client, command: Command) {
  const outcome = await prepare(client, command);
  client.record(
    outcome.kind === 'choose' ? prompts[outcome.question] : outcome.kind,
  );
  return outcome;
}
async function prepare(client: Client, command: Command): Promise<Outcome> {
  const { environment } = await client.ok<{ environment: string }>('whoami');
  if (environment !== 'test') throw Error('Solo simulador');
  const brands = (await client.ok<{ data: Brand[] }>('list_brands')).data;
  const allowed = command.author
    ? brands.filter((b) => b.id === command.author || b.name === command.author)
    : brands;
  if (!allowed.length) return choose('unauthorized');
  if (allowed.length !== 1)
    return choose(
      'brand',
      allowed.map((b) => b.id),
    );
  const brand = allowed[0]!;
  const scope = { workspaceId: brand.workspaceId, brandId: brand.id };
  const accounts = await client.ok<{ data: Account[] }>('list_accounts', scope);
  const networks = await client.ok<{ data: Network[] }>('list_networks', {
    workspaceId: brand.workspaceId,
  });
  const selection = select(accounts.data, networks.data, command.networks);
  if (selection.kind === 'choose') return selection;
  const { targets } = selection;
  const content = { text: command.text };
  const plan: Plan = { brand, environment, targets, content, at: command.at };
  if (command.mode === 'final') return send(client, plan);
  const draft = await client.ok<{ id: string; version: number }>(
    'create_post',
    { ...scope, content, targets },
  );
  return { kind: 'draft', plan, postId: draft.id, version: draft.version };
}
export async function confirm(client: Client, draft: Draft) {
  const { workspaceId } = draft.plan.brand;
  const current = await client.ok<{ version: number }>('get_post', {
    workspaceId,
    postId: draft.postId,
  });
  if (current.version !== draft.version) {
    client.record('El borrador cambió. ¿Confirmas la nueva versión?');
    return { kind: 'changed' as const, version: current.version };
  }
  const outcome = await send(client, draft.plan, draft);
  client.record(
    outcome.kind === 'choose' ? prompts[outcome.question] : outcome.kind,
  );
  return outcome;
}
