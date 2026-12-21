import { redirect } from "next/navigation";
import { getCleanerSession } from "@/lib/auth";
import { TopBar } from "@/components/TopBar";
import { CleanerLoginForm } from "./CleanerLoginForm";

export const dynamic = "force-dynamic";

export default async function CleanerLoginPage() {
  const session = await getCleanerSession();
  if (session) {
    redirect("/cleaner");
  }

  return (
    <>
      <TopBar area="Cleaning" home="/cleaner" />
      <main id="main" className="page">
        <div className="wrap wrap-s">
          <div className="page-head">
            <div>
              <h1>Cleaner login</h1>
              <p>For hostel cleaning staff. Ask the hostel office for your account.</p>
            </div>
          </div>

          <div className="card">
            <CleanerLoginForm />
          </div>
        </div>
      </main>
    </>
  );
}
