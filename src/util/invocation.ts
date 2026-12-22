/** Reading a Forge function's invocation arguments (function-reference/arguments, read 22 Dec 2026). */

/** Second argument of a Forge function. Resolvers differ: they get `accountId` at the top level. */
export interface FunctionContext {
  principal?: { accountId?: string };
}

export function accountIdOf(context: FunctionContext | undefined): string | undefined {
  return context?.principal?.accountId;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/** The request the model named, or the one the user has open when the model named none that is valid. */
export function issueKeyOf(payload: Record<string, unknown>): string | undefined {
  const named = payload['issueKey'];
  if (typeof named === 'string' && ISSUE_KEY.test(named.trim())) return named.trim();
  const open = (payload['context'] as { jira?: { issueKey?: unknown } } | undefined)?.jira?.issueKey;
  return typeof open === 'string' && ISSUE_KEY.test(open) ? open : undefined;
}
