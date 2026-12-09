type JualokalLogoProps = {
  variant?: "wordmark" | "mark";
  className?: string;
  decorative?: boolean;
};

export function JualokalLogo({
  variant = "wordmark",
  className = "",
  decorative = false,
}: JualokalLogoProps) {
  if (variant === "mark") {
    return (
      <img
        alt={decorative ? "" : "Jualokal"}
        aria-hidden={decorative || undefined}
        className={`jl-brand-mark-img ${className}`.trim()}
        decoding="async"
        src="/brand/logo-mark-on-green.png"
      />
    );
  }

  return (
    <img
      alt={decorative ? "" : "Jualokal"}
      aria-hidden={decorative || undefined}
      className={`jl-brand-wordmark ${className}`.trim()}
      decoding="async"
      src="/brand/logo-wordmark.png"
    />
  );
}
