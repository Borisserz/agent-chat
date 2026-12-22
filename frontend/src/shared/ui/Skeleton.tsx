/** Quiet shimmer skeleton placeholders (respects prefers-reduced-motion). */

type SkeletonProps = {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  className?: string;
};

export function Skeleton({ width, height = 14, radius = 8, className }: SkeletonProps) {
  const classes = className ? `ui-skeleton ${className}` : "ui-skeleton";
  return (
    <span
      className={classes}
      aria-hidden="true"
      style={{
        width: typeof width === "number" ? `${width}px` : width,
        height: typeof height === "number" ? `${height}px` : height,
        borderRadius: typeof radius === "number" ? `${radius}px` : radius,
      }}
    />
  );
}

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <div className="ui-skeleton-stack" aria-busy="true" aria-label="Загрузка…">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="ui-skeleton-row">
          <Skeleton width={32} height={32} radius={999} />
          <div className="ui-skeleton-lines">
            <Skeleton width={`${48 + ((idx * 17) % 34)}%`} height={13} />
            <Skeleton width={`${30 + ((idx * 13) % 24)}%`} height={11} />
          </div>
          <Skeleton width={68} height={24} radius={8} />
        </div>
      ))}
    </div>
  );
}
