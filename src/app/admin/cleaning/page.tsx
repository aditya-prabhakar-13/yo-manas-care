import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { db } from "@/db";
import { cleanerUsers } from "@/db/schema";
import { desc } from "drizzle-orm";
import { AdminNav } from "../AdminNav";
import { CreateCleanerModal } from "./CreateCleanerModal";
import { CleanerManageList, type CleanerAccountRow } from "./CleanerManageList";
import { CleaningTabs } from "./CleaningTabs";

export const dynamic = "force-dynamic";

export default async function AdminCleaningPage() {
  // Role-verified guard (NFR-08): a non-admin token in the admin cookie is rejected.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  // Safe columns only: the password hash never leaves the server.
  const rows: CleanerAccountRow[] = await db
    .select({
      id: cleanerUsers.id,
      username: cleanerUsers.username,
      displayName: cleanerUsers.displayName,
      phone: cleanerUsers.phone,
      isActive: cleanerUsers.isActive,
      createdAt: cleanerUsers.createdAt,
    })
    .from(cleanerUsers)
    .orderBy(desc(cleanerUsers.createdAt));

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>Cleaner accounts for the room cleaning app.</p>
            </div>
            <div className="actions">
              <CreateCleanerModal />
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning" />

          <div className="stack-l">
            <section aria-labelledby="cleaner-accounts-heading" className="stack">
              <h2 id="cleaner-accounts-heading">Cleaner accounts</h2>
              <CleanerManageList users={rows} />
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
