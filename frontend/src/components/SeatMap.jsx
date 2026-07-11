const dotAt = (i, n) => {
  const a = (Math.PI / 180) * (90 + (i * 360) / n);
  return [50 + 48 * Math.cos(a), 50 + 48 * Math.sin(a)];
};

export default function SeatMap({ seats, size = 46 }) {
  return (
    <span
      className="seatmap"
      style={{ width: size, height: size * 0.62 }}
      aria-label={`${seats.filter(Boolean).length} of ${seats.length} seats taken`}
    >
      {seats.map((taken, i) => {
        const [x, y] = dotAt(i, seats.length);
        return (
          <i
            key={i}
            className={`seatmap__dot ${taken ? 'seatmap__dot--taken' : ''}`}
            style={{ left: `${x}%`, top: `${y}%` }}
          />
        );
      })}
    </span>
  );
}
