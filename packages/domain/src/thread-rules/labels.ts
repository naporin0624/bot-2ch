import type { RuleLabel } from './define-rule-kind';
import { kindRule } from './kinds/kind';
import { bindThreadRules } from './rules';
import type { ThreadRule, ThreadRules } from './rules';

/** One row of the page: a rule, or the choices of an `any`. */
export type RuleRow = { readonly name: string; readonly values: readonly string[] };

const isKind = ({ type }: ThreadRule): boolean => type === kindRule.type;

const inOneLine = ({ name, value }: RuleLabel): string => `${name}: ${value}`;

/** What the thread is for, apart from the rows: it asks for nothing a post is refused for. */
export const threadKindOf = (rules: ThreadRules): RuleLabel | undefined =>
  bindThreadRules(rules.filter(isKind))
    .flatMap((bound) => (bound.kind === 'simple' ? [bound.rule.label] : []))
    .at(0);

export const ruleRows = (rules: ThreadRules): readonly RuleRow[] =>
  bindThreadRules(rules.filter((rule) => !isKind(rule))).map((bound) =>
    bound.kind === 'any' ? { name: 'どれか', values: bound.rules.map(({ label }) => inOneLine(label)) } : { name: bound.rule.label.name, values: [bound.rule.label.value] },
  );
