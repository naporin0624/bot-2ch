import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import * as styles from './styles.css';

/** Site header (home, 話題, search) and the page column; each route renders its own <main>. */
export const SiteLayout = ({ children }: { readonly children: ReactNode }) => (
  <div className={styles.root}>
    <header className={styles.header}>
      <Link className={styles.brand} to="/">
        bot-2ch
      </Link>
      <nav className={styles.nav} aria-label="サイト">
        <Link className={styles.navLink} to="/hot">
          話題
        </Link>
        <Link className={styles.navLink} to="/search">
          検索
        </Link>
      </nav>
    </header>
    {children}
  </div>
);
