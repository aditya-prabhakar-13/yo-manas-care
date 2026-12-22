import "./pantry.css";

// Boarder pantry segment: route-scoped styles only.
export default function PantryLayout({ children }: { children: React.ReactNode }) {
  return <div className="pa-root">{children}</div>;
}
