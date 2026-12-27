import type { PostRef } from '@bot-2ch/domain/model';
import { OtherThreadLink } from '../post-link';
import * as linkStyles from '../post-link/styles.css';
import * as styles from './styles.css';

/** The post that the thread left, under its title. */
export const ThreadOrigin = ({ post }: { readonly post: PostRef }) => (
  <div className={styles.root}>
    <p className={linkStyles.line}>
      <span className={linkStyles.item}>
        <OtherThreadLink post={post} room="tail" />
        <span className={linkStyles.tail}>から分岐</span>
      </span>
    </p>
  </div>
);
