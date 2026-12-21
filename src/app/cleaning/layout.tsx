import "../cleaning.css";

// Boarder cleaning segment: route-scoped styles only, no metadata override.
export default function CleaningLayout({ children }: { children: React.ReactNode }) {
  return <div className="cl-root">{children}</div>;
}
