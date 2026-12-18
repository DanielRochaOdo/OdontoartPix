const integer = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });

export function AnimatedNumber({ value }: { value: number | string }) {
  const text = typeof value === "number" ? integer.format(value) : value;

  // Only a new visible reading restarts the effect. Never interpolate counts.
  return <span key={text} className="counter-value tabular-nums">{text}</span>;
}
