import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import {
  COOKIE_BOARDER,
  COOKIE_SMC,
  COOKIE_ADMIN,
  COOKIE_CANTEEN,
  COOKIE_CLEANER,
} from "@/lib/auth";

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
// Exact-match boarder pages. "/canteen" is matched exactly (never as a prefix)
// so canteen staff routes (/canteen/login, /canteen/desk, ...) are not swallowed.
const BOARDER_PROTECTED = ["/", "/done", "/feedback", "/canteen"];
// Boarder sub-trees: path equals the prefix or starts with prefix + "/".
// "/cleaning" is the room cleaning boarder page (segment-bound, so "/cleaningx"
// and the cleaner portal at "/cleaner" are not matched).
// "/pantry" is the pantry booking boarder page (segment-bound, so "/pantryx"
// is not matched).
const BOARDER_PROTECTED_PREFIXES = ["/canteen/checkout", "/canteen/orders", "/cleaning", "/pantry"];
const BOARDER_AUTH_ROUTES = ["/login"];

// "/smc/pantry" is the v4.0 staff pantry page.
const SMC_PROTECTED = ["/smc/complaints", "/smc/archive", "/smc/cleaning", "/smc/pantry"];
const SMC_AUTH_ROUTES = ["/smc"];

// Canteen staff sub-trees: path equals the prefix or starts with prefix + "/".
const CANTEEN_STAFF_PREFIXES = ["/canteen/desk", "/canteen/history", "/canteen/menu"];
const CANTEEN_AUTH_ROUTE = "/canteen/login";

// Cleaner portal: "/cleaner" exactly or "/cleaner/..." (segment-bound, so
// "/cleanerx" is not matched), except the login page.
const CLEANER_AUTH_ROUTE = "/cleaner/login";

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function isBoarderProtected(pathname: string): boolean {
  return (
    BOARDER_PROTECTED.includes(pathname) ||
    matchesPrefix(pathname, BOARDER_PROTECTED_PREFIXES)
  );
}

function isCanteenStaffProtected(pathname: string): boolean {
  return matchesPrefix(pathname, CANTEEN_STAFF_PREFIXES);
}

function isCleanerProtected(pathname: string): boolean {
  return (
    (pathname === "/cleaner" || pathname.startsWith("/cleaner/")) &&
    pathname !== CLEANER_AUTH_ROUTE
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: Attach baseline security headers
// ─────────────────────────────────────────────────────────────────────────────
function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return response;
}

// ─────────────────────────────────────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────
export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const method = request.method;

  // ── CSRF Origin Defense on Mutations ───────────────────────────────────────
  if (["POST", "PUT", "DELETE", "PATCH"].includes(method)) {
    const origin = request.headers.get("origin");
    const referer = request.headers.get("referer");
    const targetHost = request.nextUrl.host;

    if (origin) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== targetHost) {
          return applySecurityHeaders(
            NextResponse.json(
              { error: "Forbidden: Cross-origin request rejected." },
              { status: 403 }
            )
          );
        }
      } catch {
        return applySecurityHeaders(
          NextResponse.json(
            { error: "Forbidden: Malformed origin header." },
            { status: 403 }
          )
        );
      }
    } else if (referer) {
      try {
        const refererHost = new URL(referer).host;
        if (refererHost !== targetHost) {
          return applySecurityHeaders(
            NextResponse.json(
              { error: "Forbidden: Cross-origin referer rejected." },
              { status: 403 }
            )
          );
        }
      } catch {
        return applySecurityHeaders(
          NextResponse.json(
            { error: "Forbidden: Malformed referer header." },
            { status: 403 }
          )
        );
      }
    }
  }

  // ── API Route Guards ───────────────────────────────────────────────────────
  if (pathname.startsWith("/api/admin/")) {
    const token = request.cookies.get(COOKIE_ADMIN)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Unauthorized: Admin session required." },
          { status: 401 }
        )
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "admin") {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Unauthorized: Invalid admin token." },
          { status: 401 }
        )
      );
    }
  }

  if (pathname.startsWith("/api/export/")) {
    const smcToken = request.cookies.get(COOKIE_SMC)?.value;
    const adminToken = request.cookies.get(COOKIE_ADMIN)?.value;

    let authorized = false;
    if (adminToken) {
      const adminSession = await verifyToken(adminToken);
      if (adminSession && (adminSession as { role?: string }).role === "admin") {
        authorized = true;
      }
    }
    if (!authorized && smcToken) {
      const smcSession = await verifyToken(smcToken);
      if (smcSession && (smcSession as { role?: string }).role === "smc") {
        authorized = true;
      }
    }

    if (!authorized) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Unauthorized: SMC or Admin session required." },
          { status: 401 }
        )
      );
    }
  }

  // ── Boarder routes ─────────────────────────────────────────────────────────
  if (isBoarderProtected(pathname)) {
    const token = request.cookies.get(COOKIE_BOARDER)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.redirect(new URL("/login", request.url))
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "boarder") {
      const response = NextResponse.redirect(new URL("/login", request.url));
      response.cookies.delete(COOKIE_BOARDER);
      return applySecurityHeaders(response);
    }
  }

  if (BOARDER_AUTH_ROUTES.some((p) => pathname === p)) {
    const token = request.cookies.get(COOKIE_BOARDER)?.value;
    if (token) {
      const session = await verifyToken(token);
      if (session && (session as { role?: string }).role === "boarder") {
        return applySecurityHeaders(
          NextResponse.redirect(new URL("/", request.url))
        );
      }
    }
  }

  // ── Canteen staff routes ───────────────────────────────────────────────────
  if (isCanteenStaffProtected(pathname)) {
    const token = request.cookies.get(COOKIE_CANTEEN)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.redirect(new URL(CANTEEN_AUTH_ROUTE, request.url))
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "canteen") {
      const response = NextResponse.redirect(new URL(CANTEEN_AUTH_ROUTE, request.url));
      response.cookies.delete(COOKIE_CANTEEN);
      return applySecurityHeaders(response);
    }
  }

  if (pathname === CANTEEN_AUTH_ROUTE) {
    const token = request.cookies.get(COOKIE_CANTEEN)?.value;
    if (token) {
      const session = await verifyToken(token);
      if (session && (session as { role?: string }).role === "canteen") {
        return applySecurityHeaders(
          NextResponse.redirect(new URL("/canteen/desk", request.url))
        );
      }
    }
  }

  // ── Cleaner routes ─────────────────────────────────────────────────────────
  if (isCleanerProtected(pathname)) {
    const token = request.cookies.get(COOKIE_CLEANER)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.redirect(new URL(CLEANER_AUTH_ROUTE, request.url))
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "cleaner") {
      const response = NextResponse.redirect(new URL(CLEANER_AUTH_ROUTE, request.url));
      response.cookies.delete(COOKIE_CLEANER);
      return applySecurityHeaders(response);
    }
  }

  if (pathname === CLEANER_AUTH_ROUTE) {
    const token = request.cookies.get(COOKIE_CLEANER)?.value;
    if (token) {
      const session = await verifyToken(token);
      if (session && (session as { role?: string }).role === "cleaner") {
        return applySecurityHeaders(
          NextResponse.redirect(new URL("/cleaner", request.url))
        );
      }
    }
  }

  // ── SMC routes ─────────────────────────────────────────────────────────────
  if (SMC_PROTECTED.some((p) => pathname.startsWith(p))) {
    const token = request.cookies.get(COOKIE_SMC)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.redirect(new URL("/smc", request.url))
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "smc") {
      const response = NextResponse.redirect(new URL("/smc", request.url));
      response.cookies.delete(COOKIE_SMC);
      return applySecurityHeaders(response);
    }
  }

  // ── Admin routes ───────────────────────────────────────────────────────────
  if (
    pathname === "/admin" ||
    (pathname.startsWith("/admin/") && pathname !== "/admin/login")
  ) {
    const token = request.cookies.get(COOKIE_ADMIN)?.value;
    if (!token) {
      return applySecurityHeaders(
        NextResponse.redirect(new URL("/admin/login", request.url))
      );
    }
    const session = await verifyToken(token);
    if (!session || (session as { role?: string }).role !== "admin") {
      const response = NextResponse.redirect(new URL("/admin/login", request.url));
      response.cookies.delete(COOKIE_ADMIN);
      return applySecurityHeaders(response);
    }
  }

  if (pathname === "/admin/login") {
    const token = request.cookies.get(COOKIE_ADMIN)?.value;
    if (token) {
      const session = await verifyToken(token);
      if (session && (session as { role?: string }).role === "admin") {
        return applySecurityHeaders(
          NextResponse.redirect(new URL("/admin", request.url))
        );
      }
    }
  }

  return applySecurityHeaders(NextResponse.next());
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — match all guarded pages and protected APIs
// ─────────────────────────────────────────────────────────────────────────────
export const config = {
  matcher: [
    "/",
    "/login",
    "/done",
    "/feedback",
    "/canteen",
    "/canteen/:path*",
    "/cleaning",
    "/cleaning/:path*",
    "/pantry",
    "/pantry/:path*",
    "/cleaner",
    "/cleaner/:path*",
    "/smc",
    "/smc/:path*",
    "/admin",
    "/admin/:path*",
    "/api/admin/:path*",
    "/api/export/:path*",
  ],
};
