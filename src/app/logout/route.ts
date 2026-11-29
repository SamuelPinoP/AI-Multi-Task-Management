import { NextResponse } from "next/server";

// Old links to /logout. Logging out is a POST to /api/auth/logout, so that a link's prefetch can never
// end a session; this only goes Home, where logging out lands too: a guest workspace when signed out (#544).
export function GET(request: Request) {
  return NextResponse.redirect(new URL("/", request.url), 307);
}
