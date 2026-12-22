import { PANTRY_HISTORY_COPY as H, type PantryStaffHistoryRow } from "@/lib/pantry-history";

// Staff booking history table. Snapshots only: no phone, no student id. Server only.
export function PantryHistoryTable({ rows }: { rows: PantryStaffHistoryRow[] }) {
  const h = H.heads;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{h.booking}</th>
            <th>{h.boarder}</th>
            <th>{h.room}</th>
            <th>{h.started}</th>
            <th>{h.ended}</th>
            <th>{h.duration}</th>
            <th>{h.closedBy}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="nowrap">
                <span className="mono">{r.ref}</span> <span className={r.statusClass}>{r.statusLabel}</span>
              </td>
              <td>
                {r.name}
                <div className="small muted mono">{r.rollNumber}</div>
              </td>
              <td>
                <strong>{r.room}</strong>
              </td>
              <td className="nowrap">
                {r.dateLabel}
                <div className="small muted">{r.startTime}</div>
              </td>
              <td className="nowrap">{r.endLabel}</td>
              <td className="nowrap">{r.duration}</td>
              <td>
                {r.closedBy ?? <span className="muted">{H.none}</span>}
                {r.reason && <div className="small muted">{r.reason}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
