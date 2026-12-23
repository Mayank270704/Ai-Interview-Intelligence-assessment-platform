import { Skeleton } from "@/components/ui";

import styles from "./auth.module.css";

/** Holds the form's shape while search params resolve, so nothing jumps. */
export default function AuthFormSkeleton({ title }: { title: string }) {
  return (
    <div aria-busy="true">
      <header className={styles.head}>
        <h1 className={styles.title}>{title}</h1>
      </header>
      <div className={styles.skeleton}>
        <Skeleton width="70%" />
        <Skeleton variant="block" />
        <Skeleton variant="block" />
      </div>
    </div>
  );
}
