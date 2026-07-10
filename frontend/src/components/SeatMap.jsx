const SEAT_DOTS = [
  [50, 98], [15, 87], [2, 50], [15, 13], [50, 2], [85, 13], [98, 50], [85, 87],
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
