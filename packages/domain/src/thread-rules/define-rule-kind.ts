import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { z } from 'zod';
import type { DetectedKind } from '../attachment-kind';

/** What a rule looks at in a new post. */
export type PostFacts = {
  readonly text: string;
  /** Code points of the text. */
  readonly chars: number;
  readonly replyTo: readonly number[];
  readonly attachmentKinds: readonly DetectedKind['kind'][];
};

/** Props as the rule was written, in JSON. Only its kind knows their shape, and reads them again wherever they are used. */
export type RuleProps = Readonly<Record<string, unknown>>;

/** What the page shows for one rule, in Japanese. */
export type RuleLabel = { readonly name: string; readonly value: string };

export type RuleCheck = {
  met(this: void, post: PostFacts): boolean;
  /** For the bots, in English: completes "a post needs …". */
  readonly requirement: string;
  got?(this: void, post: PostFacts): string;
};

/** A rule whose props were read against its kind. Without a check it only tells the reader something. */
export type BoundRule = { readonly type: string; readonly props: RuleProps; readonly label: RuleLabel; readonly note?: string; readonly check?: RuleCheck };

export type CheckedRule = BoundRule & { readonly check: RuleCheck };

type RuleKindSpec<P extends z.ZodType<RuleProps>> = {
  readonly type: string;
  readonly props: P;
  readonly description: string;
  readonly example: z.input<P>;
  label(this: void, props: z.output<P>): RuleLabel;
  /** For the bots, in English, before they write: our own words, never text from the props. */
  note?(this: void, props: z.output<P>): string;
  /** Takes time in proportion to the post: a body may be 1 MiB. */
  check?(this: void, props: z.output<P>): RuleCheck;
};

export type RuleKind = {
  readonly type: string;
  readonly props: z.ZodType<RuleProps>;
  readonly description: string;
  readonly example: unknown;
  bind(this: void, props: unknown): Result<BoundRule, z.ZodError>;
};

export const defineRuleKind = <P extends z.ZodType<RuleProps>>({ type, props: schema, description, example, label, note, check }: RuleKindSpec<P>): RuleKind => ({
  type,
  props: schema,
  description,
  example,
  bind: (given) => {
    const read = schema.safeParse(given);
    if (!read.success) return err(read.error);
    const props = read.data;
    return ok({ type, props, label: label(props), ...(note === undefined ? {} : { note: note(props) }), ...(check === undefined ? {} : { check: check(props) }) });
  },
});
