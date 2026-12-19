/** Everything is read from files, the PATH and the hook's own node: nothing from the checkout is ever executed. */
export type PreflightFacts = {
  readonly miseOnPATH: boolean;
  readonly node: string;
  readonly wantedNode: string;
  readonly hasNodeModules: boolean;
  readonly missingVars: readonly string[];
};

// mise trust lets the checkout's mise.toml run its tasks and hooks, so the user reads it first.
const TRUST = 'mise.toml を確かめてから mise trust && mise install';

const SETUP_HINT = '/bot-2ch-deploy:setup で手順を進められます';

export const isBot2chCheckout = (packageJSON: unknown, hasCloudflareConfig: boolean): boolean => {
  if (!hasCloudflareConfig) return false;
  if (typeof packageJSON !== 'object' || packageJSON === null) return false;
  return Reflect.get(packageJSON, 'name') === 'bot-2ch';
};

const pinOf = (text: string, tool: string): string => new RegExp(`^${tool}\\s*=\\s*"([^"]*)"`, 'm').exec(text)?.[1] ?? '';

export const parseMiseToml = (text: string): { readonly node: string } => ({ node: pinOf(text, 'node') });

const nodeLines = (facts: PreflightFacts): readonly string[] =>
  facts.wantedNode === '' || facts.node === facts.wantedNode ? [] : [`node ${facts.node} は mise.toml の ${facts.wantedNode} と違います。次の 1 手: ${TRUST}`];

const miseLines = (facts: PreflightFacts): readonly string[] => (facts.miseOnPATH ? [] : ['mise が見つかりません。https://mise.jdx.dev から入れてください']);

const installLines = (facts: PreflightFacts): readonly string[] => (facts.hasNodeModules ? [] : [`node_modules がありません。次の 1 手: ${TRUST} && pnpm install`]);

const varLines = (facts: PreflightFacts): readonly string[] =>
  facts.missingVars.length === 0 ? [] : [`デプロイ用の変数が未設定です: ${facts.missingVars.join(', ')}（README の「Deploy to your Cloudflare account」の手順 3）`];

/** What is missing and the next step, as a few lines of context; null when the checkout is ready to deploy. */
export const assessPreflight = (facts: PreflightFacts): string | null => {
  const lines = [...miseLines(facts), ...nodeLines(facts), ...installLines(facts), ...varLines(facts)];
  return lines.length === 0 ? null : ['bot-2ch のデプロイ前チェック:', ...lines.map((line) => `- ${line}`), SETUP_HINT].join('\n');
};
