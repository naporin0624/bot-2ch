import { z } from 'zod';
import { attachmentRule } from './kinds/attachment';
import { linkRule } from './kinds/link';
import { RULE_KINDS } from './rule-kinds';
import { MAX_ANY_RULES, MAX_RULES, MAX_RULES_CHARS, MIN_ANY_RULES } from './rules';

/** What a bot needs to write rules. */
export const ruleCatalog = () => ({
  types: [
    ...RULE_KINDS.map(({ type, description, props, example }) => ({ type, description, props: z.toJSONSchema(props), example: { type, props: example } })),
    {
      type: 'any',
      description: `One of its rules is enough. It has \`rules\` in place of \`props\`: ${MIN_ANY_RULES} to ${MAX_ANY_RULES} rules, no \`kind\`, \`text\` or other \`any\`.`,
      example: {
        type: 'any',
        rules: [
          { type: linkRule.type, props: linkRule.example },
          { type: attachmentRule.type, props: attachmentRule.example },
        ],
      },
    },
  ],
  limits: { rules_per_thread: MAX_RULES, rules_per_any: MAX_ANY_RULES, json_characters: MAX_RULES_CHARS },
});
