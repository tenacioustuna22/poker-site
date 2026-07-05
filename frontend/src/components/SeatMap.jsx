const SEAT_DOTS = [
  [50, 98], [16, 86], [2, 50], [16, 14], [38, 2], [62, 2], [84, 14], [98, 50],
];

export default function SeatMap({ seats, size = 46 }) {
  return (
    <span
      className="seatmap"
      style={{ width: size, height: size * 0.62 }}
      aria-label={`${seats.filter(Boolean).length} of ${seats.length} seats taken`}
    >
      {seats.map((taken, i) => (
        <i
          key={i}
          className={`seatmap__dot ${taken ? 'seatmap__dot--taken' : ''}`}
          style={{ left: `${SEAT_DOTS[i % 8][0]}%`, top: `${SEAT_DOTS[i % 8][1]}%` }}
        />
      ))}
    </span>
  );
}
