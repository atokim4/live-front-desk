/** A laced bicycle wheel: spokes leave the hub at a tangent and cross, as they do on a real one. */
export function Wheel({ spokes = 32, turning = false, className = "" }: { spokes?: number; turning?: boolean; className?: string }) {
  const at = (r: number, turn: number) => `${(50 + r * Math.cos(turn * 2 * Math.PI)).toFixed(2)} ${(50 + r * Math.sin(turn * 2 * Math.PI)).toFixed(2)}`;
  const lacing = Array.from({ length: spokes }, (_, i) => `M${at(5.4, (i + (i % 2 ? 5.2 : -5.2)) / spokes)}L${at(42.6, i / spokes)}`).join("");
  return (
    <svg viewBox="0 0 100 100" className={`wheel ${turning ? "turning" : ""} ${className}`} aria-hidden="true">
      <circle cx="50" cy="50" r="47" className="tyre" />
      <circle cx="50" cy="50" r="43.4" className="rim" />
      <path d={lacing} className="spokes" />
      <path d={`M${at(41.8, 0.262)}L${at(37.6, 0.262)}`} className="valve" />
      <circle cx="50" cy="50" r="6" className="hub" />
      <circle cx="50" cy="50" r="1.9" className="axle" />
    </svg>
  );
}
