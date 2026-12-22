import { PANTRY_COPY, type PantryHistoryRow } from "@/lib/pantry-boarder";

export function PantryHistory({ rows, note }: { rows: PantryHistoryRow[]; note: string | null }) {
  return (
    <section className="card">
      <div className="card-head"><h2>{PANTRY_COPY.historyTitle}</h2></div>
      {rows.length === 0 ? (
        <div className="empty">{PANTRY_COPY.historyEmpty}</div>
      ) : (
        <ul className="lines">
          {rows.map((r) => (
            <li key={r.id}>
              <span>
                {r.dateLabel}, {r.startTime} to {r.endTime}
                <span className="pa-note">{r.duration}, {r.closedBy}{r.reason && `: ${r.reason}`}</span>
              </span>
              <span className="mono">{r.ref}</span>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="pa-note">{note}</p>}
    </section>
  );
}
