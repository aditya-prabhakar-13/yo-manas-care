import { PANTRY_COPY, type PantryBoarderState, type PantryBoarderView, type PantryHistoryRow } from "@/lib/pantry-boarder";

type Own = Extract<PantryBoarderState, { kind: "own" }>["booking"];
type Occupied = Extract<PantryBoarderState, { kind: "occupied" }>;

function Kv({ items }: { items: [string, string][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Head({ title, tag }: { title: string; tag?: React.ReactNode }) {
  return (
    <div className="card-head">
      <h2>{title}</h2>
      {tag}
    </div>
  );
}

function AvailableCard({ canBook }: { canBook: boolean }) {
  return (
    <section className="card fill-lime stack">
      <Head title="Available" />
      <p>{PANTRY_COPY.keyInstructions}</p>
      {canBook && (
        <a href="/pantry?confirm=book" className="btn btn-primary btn-block">
          {PANTRY_COPY.bookButton}
        </a>
      )}
    </section>
  );
}

function OwnCard({ booking: b }: { booking: Own }) {
  return (
    <section className="card pa-live fill-pink stack">
      <Head title={PANTRY_COPY.activeTitle} tag={<span className="tag tag-ink">Active</span>} />
      <p className="figure pa-ref">{b.ref}</p>
      <Kv
        items={[
          ["Name", b.name],
          ["Roll number", b.rollNumber],
          ["Room", b.blockRoom],
          ["Date", b.dateLabel],
          ["Started", b.startTime],
          ["Duration", b.duration],
        ]}
      />
      <a href="/pantry?confirm=end" className="btn btn-ink btn-block">
        {PANTRY_COPY.endButton}
      </a>
    </section>
  );
}

// ADR-v4-02: timing only, never who holds the pantry.
function OccupiedCard({ state }: { state: Occupied }) {
  return (
    <section className="card stack">
      <Head title="Occupied" />
      <p>{PANTRY_COPY.occupied}</p>
      <Kv
        items={[
          ["Date", state.dateLabel],
          ["Started", state.startTime],
          ["Duration so far", state.duration],
        ]}
      />
    </section>
  );
}

function UnavailableCard({ reason }: { reason: string }) {
  return (
    <section className="card stack">
      <Head title={PANTRY_COPY.unavailableTitle} />
      <p>{reason}</p>
    </section>
  );
}

export function PantryState({ view }: { view: PantryBoarderView }) {
  const s = view.state;
  switch (s.kind) {
    case "own":
      return <OwnCard booking={s.booking} />;
    case "occupied":
      return <OccupiedCard state={s} />;
    case "unavailable":
      return <UnavailableCard reason={s.reason} />;
    default:
      return <AvailableCard canBook={view.canBook} />;
  }
}

export function EndedCard({ row }: { row: PantryHistoryRow }) {
  return (
    <section className="card pa-ended stack">
      <Head title={PANTRY_COPY.endedTitle} tag={<span className="tag">Ended</span>} />
      <p className="figure pa-ref">
        <span className="visually-hidden">Reference </span>
        {row.ref}
      </p>
      <Kv
        items={[
          ["Date", row.dateLabel],
          ["Started", row.startTime],
          ["Ended", row.endTime],
          ["Duration", row.duration],
          ["Closed", row.closedBy],
        ]}
      />
      <p className="pa-note">{PANTRY_COPY.endedNote}</p>
    </section>
  );
}
