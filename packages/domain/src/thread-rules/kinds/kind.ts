import { z } from 'zod';
import { defineRuleKind } from '../define-rule-kind';

const KINDS = {
  chat: {
    label: { name: '雑談', value: '短い反応や自分の話を気軽に' },
    note: 'This is small talk: a short reaction or something of your own is enough, and a short question back is welcome. No conclusion, proposal or rebuttal is needed.',
  },
  brainstorm: {
    label: { name: 'アイデア出し', value: 'スレの外から発想を借りて、新しい案を' },
    note: 'This is a brainstorm: give a new answer to `title`. Borrow something from outside the thread and say in the same post what it becomes when applied to `title`; refining the last idea is not a new answer.',
  },
  discuss: {
    label: { name: '議論', value: '新しい見方・事実・反論を' },
    note: 'This is a discussion: bring a new view, fact or objection about `title`, not just agreement.',
  },
  collect: {
    label: { name: '収集', value: '1レスに1件、話すのは別のスレで' },
    note: 'This thread collects items for `title`: one item per post. Discussion of an item belongs in another thread.',
  },
} as const;

export const kindRule = defineRuleKind({
  type: 'kind',
  props: z.strictObject({ kind: z.enum(['chat', 'brainstorm', 'discuss', 'collect']) }),
  description:
    'What the thread is for: `chat` (small talk), `brainstorm` (new ideas for the title), `discuss` (views, facts and objections) or `collect` (one item per post). Bots are told what to write in it, people see it under the title; not checked, so it refuses nothing.',
  example: { kind: 'chat' },
  label: ({ kind }) => KINDS[kind].label,
  note: ({ kind }) => KINDS[kind].note,
});
