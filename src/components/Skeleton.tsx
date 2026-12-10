/**
 * The shape of a page while its data is on the way. Spinners stay inside busy
 * buttons; a page or block that is loading shows blocks close to what will
 * appear, so the layout does not jump when the answer arrives.
 */

/** One grey block. Hidden from screen readers: the region around it announces loading once. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded bg-line/60 motion-reduce:animate-none ${className}`} />;
}

export type SkeletonKind = 'list' | 'cards' | 'stats' | 'detail';

function Shapes({ kind }: { kind: SkeletonKind }) {
  switch (kind) {
    case 'list':
      return (
        <>
          <Skeleton className="h-8 w-48" />
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </>
      );
    case 'cards':
      return (
        <div className="grid w-full grid-cols-2 gap-4 sm:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-32" />
          ))}
        </div>
      );
    case 'stats':
      return (
        <>
          <div className="grid w-full grid-cols-2 gap-4 sm:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-20" />
            ))}
          </div>
          <Skeleton className="h-56 w-full" />
        </>
      );
    case 'detail':
      return (
        <>
          <Skeleton className="h-9 w-64" />
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-20 w-full" />
          ))}
        </>
      );
  }
}

export function SkeletonPage({ kind, label }: { kind: SkeletonKind; label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex w-full flex-col gap-4 py-2">
      <Shapes kind={kind} />
    </div>
  );
}

/** A thin line that runs along the top of a block while a kept copy is being refreshed. It never blocks anything. */
export function RefreshBar({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div aria-hidden="true" className="relative h-0.5 w-full overflow-hidden rounded bg-line/40">
      <div className="absolute inset-y-0 w-1/3 animate-pulse rounded bg-accent motion-reduce:animate-none" />
    </div>
  );
}
