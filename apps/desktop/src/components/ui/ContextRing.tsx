export function ContextRing({ percentage }: { percentage: number }) {
  const safePercentage = Math.max(0, Math.min(100, percentage));
  const radius = 7;
  const circumference = 2 * Math.PI * radius;

  return (
    <svg
      viewBox="0 0 20 20"
      className="ctx-ring"
      data-context-ring="g2"
      aria-hidden="true"
    >
      <circle
        className="ctx-ring-track"
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        strokeWidth="2.5"
      />
      <circle
        className="ctx-ring-fill"
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - safePercentage / 100)}
      />
    </svg>
  );
}
