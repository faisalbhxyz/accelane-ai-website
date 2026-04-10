import { NextResponse, type NextRequest } from "next/server";

// Serve the Framer snapshot for all non-asset routes (keeps pixel-perfect routing feel).
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Allow Next internals + static assets through.
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/_assets") ||
    pathname.startsWith("/framer") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml"
  ) {
    return NextResponse.next();
  }

  // If it looks like a file request, don't rewrite (e.g. /image.png).
  if (pathname.includes(".") && !pathname.endsWith(".")) {
    return NextResponse.next();
  }

  // Everything else -> root HTML.
  const url = req.nextUrl.clone();
  url.pathname = "/";
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!api).*)"]
};

