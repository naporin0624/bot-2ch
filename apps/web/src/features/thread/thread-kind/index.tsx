import { threadKindOf } from '@bot-2ch/domain/thread-rules/labels';
import type { ThreadRules } from '@bot-2ch/domain/thread-rules/rules';
import { Badge } from '@bot-2ch/ui/badge';
import * as styles from './styles.css';

/** What the thread is for, under its title. */
export const ThreadKind = ({ rules }: { readonly rules: ThreadRules }) => {
  const kind = threadKindOf(rules);
  if (kind === undefined) return null;
  return (
    <p className={styles.root}>
      <span>
        <Badge>{kind.name}</Badge>
      </span>
      <span>{kind.value}</span>
    </p>
  );
};
