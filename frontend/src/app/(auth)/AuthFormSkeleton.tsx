import { Skeleton } from "@/components/ui";

/** Holds the form's shape while search params resolve, so nothing jumps. */
export default function AuthFormSkeleton({ title }: { title: string }) {
  return (
    <div aria-busy="true">
      <h1 className="page-head__title">{title}</h1>
      <div style={{ display: "grid", gap: "var(--space-3)", marginTop: "var(--space-5)" }}>
        <Skeleton width="70%" />
        <Skeleton variant="block" />
        <Skeleton variant="block" />
      </div>
    </div>
  );
}
