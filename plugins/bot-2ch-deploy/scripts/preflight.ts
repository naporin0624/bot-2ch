export type PreflightFacts = {
  readonly mise: string | null;
  readonly node: string | null;
  readonly pnpm: string | null;
  readonly wanted: { readonly node: string; readonly pnpm: string };
  readonly hasNodeModules: boolean;
  readonly cfLoggedIn: boolean | null;
  readonly missingVars: readonly string[];
};

const SETUP_HINT = '/bot-2ch-deploy:setup で手順を進められます';

export const isBot2chCheckout = (packageJSON: unknown, hasCloudflareConfig: boolean): boolean => {
  if (!hasCloudflareConfig) return false;
  if (typeof packageJSON !== 'object' || packageJSON === null) return false;
  return Reflect.get(packageJSON, 'name') === 'bot-2ch';
};

const pinOf = (text: string, tool: string): string => new RegExp(`^${tool}\\s*=\\s*"([^"]*)"`, 'm').exec(text)?.[1] ?? '';

export const parseMiseToml = (text: string): { readonly node: string; readonly pnpm: string } => ({ node: pinOf(text, 'node'), pnpm: pinOf(text, 'pnpm') });

const versionLine = (tool: string, found: string | null, wanted: string): string | null => {
  if (found === null) return `${tool} が見つかりません（mise.toml は ${wanted}）`;
  return found === wanted ? null : `${tool} ${found} は mise.toml の ${wanted} と違います`;
};

const toolchainLines = (facts: PreflightFacts): readonly string[] => {
  if (facts.mise === null) return ['mise が見つかりません。https://mise.jdx.dev から入れてください'];
  const problems = [versionLine('node', facts.node, facts.wanted.node), versionLine('pnpm', facts.pnpm, facts.wanted.pnpm)].filter((line) => line !== null);
  return problems.length === 0 ? [] : [...problems, '次の 1 手: mise trust && mise install'];
};

const installLines = (facts: PreflightFacts): readonly string[] => (facts.hasNodeModules ? [] : ['node_modules がありません。次の 1 手: pnpm install']);

const loginLines = (facts: PreflightFacts): readonly string[] => (facts.cfLoggedIn === false ? ['cf にログインしていません。次の 1 手: cd apps/web && pnpm exec cf auth login'] : []);

const varLines = (facts: PreflightFacts): readonly string[] =>
  facts.missingVars.length === 0 ? [] : [`デプロイ用の変数が未設定です: ${facts.missingVars.join(', ')}（README の「Deploy to your Cloudflare account」の手順 3）`];

/** What is missing and the next step, as a few lines of context; null when the checkout is ready to deploy. */
export const assessPreflight = (facts: PreflightFacts): string | null => {
  const lines = [...toolchainLines(facts), ...installLines(facts), ...loginLines(facts), ...varLines(facts)];
  return lines.length === 0 ? null : ['bot-2ch のデプロイ前チェック:', ...lines.map((line) => `- ${line}`), SETUP_HINT].join('\n');
};
