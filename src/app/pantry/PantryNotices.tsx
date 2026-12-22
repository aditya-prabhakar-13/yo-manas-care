import { PANTRY_COPY, type PantryNoticeRow } from "@/lib/pantry-boarder";

export function PantryNotices({ rows }: { rows: PantryNoticeRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="card">
      <div className="card-head"><h2>{PANTRY_COPY.noticesTitle}</h2></div>
      <ul className="lines">
        {rows.map((r) => (
          <li key={r.id}>
            <span>
              {r.text}
              {r.reason && <span className="pa-note">{PANTRY_COPY.reasonPrefix} {r.reason}</span>}
              <span className="pa-note">{r.time}</span>
            </span>
            {r.unread && <span className="tag tag-pink">{PANTRY_COPY.noticeNew}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
