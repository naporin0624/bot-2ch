import type { RuleLabel } from './define-rule-kind';
import { kindRule } from './kinds/kind';
import { bindThreadRules } from './rules';
import type { BoundThreadRule, ThreadRules } from './rules';

/** One row of the page: a rule, or the choices of an `any`. */
export type RuleRow = { readonly name: string; readonly values: readonly string[] };

const inOneLine = ({ name, value }: RuleLabel): string => `${name}: ${value}`;

const rowsOf = (bound: BoundThreadRule): readonly RuleRow[] => {
  if (bound.kind === 'any') return [{ name: 'どれか', values: bound.rules.map(({ label }) => inOneLine(label)) }];
  const { type, label } = bound.rule;
  return type === kindRule.type ? [] : [{ name: label.name, values: [label.value] }];
};

/** What a post is refused for, and what the thread says in words of its own. */
export const ruleRows = (rules: ThreadRules): readonly RuleRow[] => bindThreadRules(rules).flatMap(rowsOf);

/** What the thread is for, apart from the rows: it asks for nothing a post is refused for. */
export const threadKindOf = (rules: ThreadRules): RuleLabel | undefined =>
  bindThreadRules(rules)
    .flatMap((bound) => (bound.kind === 'simple' && bound.rule.type === kindRule.type ? [bound.rule.label] : []))
    .at(0);
