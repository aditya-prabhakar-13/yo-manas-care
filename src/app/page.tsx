import { redirect } from "next/navigation";
import Link from "next/link";
import { getBoarderSession } from "@/lib/auth";
import { logoutBoarderAction } from "@/actions/boarder-auth";
import { TopBar } from "@/components/TopBar";
import { countStudentUnread } from "@/lib/notifications-db";
import { unreadBadge } from "@/lib/cleaning-notifications";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getBoarderSession();
  if (!session) {
    redirect("/login");
  }
  const unread = await countStudentUnread(session.studentId).catch(() => 0);

  return (
    <>
      <TopBar area="Boarder portal" logout={logoutBoarderAction} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>What do you need?</h1>
              <p>
                Signed in as <strong>{session.name}</strong>, {session.blockRoom}
              </p>
            </div>
          </div>

          <div className="tiles">
            <Link href="/feedback" className="tile fill-pink">
              <h2>MANAS MESS FEEDBACK</h2>
              <p>Report a mess meal issue to SMC</p>
            </Link>

            {/* Plain <a>: /canteen needs a full load for its inline live-total script. */}
            <a href="/canteen" className="tile fill-lime">
              <h2>CANTEEN FOOD ORDERING</h2>
              <p>Order from the canteen, pay on delivery</p>
            </a>

            <Link href="/cleaning" className="tile">
              <h2>Room cleaning</h2>
              <p>Book a slot to get your room cleaned</p>
              {unreadBadge(unread) && <span className="tag tag-pink">{unreadBadge(unread)}</span>}
            </Link>
          </div>
        </div>
      </main>
    </>
  );
}
