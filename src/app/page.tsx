import { redirect } from "next/navigation";
import Link from "next/link";
import { getBoarderSession } from "@/lib/auth";
import { logoutBoarderAction } from "@/actions/boarder-auth";
import { TopBar } from "@/components/TopBar";
import { countStudentUnread } from "@/lib/notifications-db";
import { unreadBadge } from "@/lib/cleaning-notifications";
import { getPantryStatus } from "@/lib/pantry-db";
import { countPantryUnread } from "@/lib/pantry-boarder-db";
import { pantryTileTag } from "@/lib/pantry-boarder";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getBoarderSession();
  if (!session) {
    redirect("/login");
  }
  // Each read fails on its own, so a pantry outage never breaks the home page.
  // The pantry badge has its own count: the cleaning count excludes pantry rows.
  const [unread, pantry, pantryUnread] = await Promise.all([
    countStudentUnread(session.studentId).catch(() => 0),
    getPantryStatus().catch(() => null),
    countPantryUnread(session.studentId).catch(() => 0),
  ]);
  const pantryTag = pantryTileTag(pantry, session.studentId);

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

            <Link href="/pantry" className="tile">
              <h2>Pantry booking</h2>
              <p>Book the pantry and show it at the security desk</p>
              {pantryTag && <span className={pantryTag.className}>{pantryTag.label}</span>}
              {unreadBadge(pantryUnread) && <span className="tag tag-pink">{unreadBadge(pantryUnread)}</span>}
            </Link>
          </div>
        </div>
      </main>
    </>
  );
}
