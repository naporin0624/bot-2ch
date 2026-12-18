import type { ReactNode } from 'react';
import * as styles from './styles.css';

/** The page's one <main>; headings inside it start at h1. */
export const PageMain = ({ children }: { readonly children: ReactNode }) => <main className={styles.root}>{children}</main>;

export const PageTitle = ({ children }: { readonly children: ReactNode }) => <h1 className={styles.title}>{children}</h1>;
