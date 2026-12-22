import { PANTRY_CLOSERS, PANTRY_STATUSES } from "@/lib/pantry-rules";
import { PANTRY_STAFF_HISTORY_PATHS, type PantryStaffRole } from "@/lib/pantry-staff";
import {
  PANTRY_HISTORY_COPY as H,
  PANTRY_HISTORY_FIELDS as F,
  PANTRY_ROOM_INPUT_MAX,
  PANTRY_WHO_MAX,
  hasPantryHistoryFilters,
  type PantryHistoryFilters as Filters,
} from "@/lib/pantry-history";

// Staff history filters: a plain GET form (IST dates), then the ignored-filters note. Server only.
export function PantryHistoryFilters({ role, filters, ignored }: { role: PantryStaffRole; filters: Filters; ignored: string[] }) {
  return (
    <>
      <form method="get" action={PANTRY_STAFF_HISTORY_PATHS[role]} className="panel stack">
        <div className="grid">
          <div className="field">
            <label htmlFor="ph-from">{H.fromLabel}</label>
            <input id="ph-from" type="date" name={F.from} defaultValue={filters.from ?? ""} />
          </div>
          <div className="field">
            <label htmlFor="ph-to">{H.toLabel}</label>
            <input id="ph-to" type="date" name={F.to} defaultValue={filters.to ?? ""} />
          </div>
          <div className="field">
            <label htmlFor="ph-who">{H.whoLabel}</label>
            <input id="ph-who" type="text" name={F.who} defaultValue={filters.who ?? ""} maxLength={PANTRY_WHO_MAX} />
          </div>
          <div className="field">
            <label htmlFor="ph-room">{H.roomLabel}</label>
            <input id="ph-room" type="text" name={F.room} defaultValue={filters.room ?? ""} placeholder={H.roomPlaceholder} maxLength={PANTRY_ROOM_INPUT_MAX} />
          </div>
          <div className="field">
            <label htmlFor="ph-status">{H.statusLabel}</label>
            <select id="ph-status" name={F.status} defaultValue={filters.status ?? ""}>
              <option value="">{H.anyStatus}</option>
              {PANTRY_STATUSES.map((s) => (
                <option key={s} value={s}>{H.statusOptions[s]}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ph-closed">{H.closedByLabel}</label>
            <select id="ph-closed" name={F.closedBy} defaultValue={filters.closedBy ?? ""}>
              <option value="">{H.anyone}</option>
              {PANTRY_CLOSERS.map((c) => (
                <option key={c} value={c}>{H.closerOptions[c]}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="row">
          <button type="submit" className="btn btn-ink">{H.apply}</button>
          {hasPantryHistoryFilters(filters) && <a href={PANTRY_STAFF_HISTORY_PATHS[role]} className="btn">{H.clear}</a>}
        </div>
      </form>
      {ignored.length > 0 && (
        <div className="alert alert-error" role="status">
          <strong>{H.ignoredTitle}</strong>
          {ignored.join(", ")}
        </div>
      )}
    </>
  );
}
