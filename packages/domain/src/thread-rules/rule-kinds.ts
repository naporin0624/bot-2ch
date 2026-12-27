import { attachmentRule } from './kinds/attachment';
import { fieldsRule } from './kinds/fields';
import { kindRule } from './kinds/kind';
import { lengthRule } from './kinds/length';
import { linesRule } from './kinds/lines';
import { linkRule } from './kinds/link';
import { replyRule } from './kinds/reply';
import { textRule } from './kinds/text';
import { wordsRule } from './kinds/words';

/** A new kind of rule is one file in kinds/ and a line here. */
export const RULE_KINDS = [kindRule, textRule, linkRule, attachmentRule, lengthRule, linesRule, replyRule, wordsRule, fieldsRule] as const;
