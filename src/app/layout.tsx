import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import "./globals.css";
import { AiChatProvider } from "@/components/ai/ai-chat-provider";
import { SpeechInitScript } from "@/components/ai/ai-microphone";
import { AppShell } from "@/components/app-shell";
import { LastShell } from "@/components/last-shell";
import { PageSkeleton } from "@/components/page-skeleton";
import { ServiceWorkerRegistration } from "@/components/pwa";
import { SessionWatch } from "@/components/session-watch";
import { ThemeInitScript, ThemeProvider } from "@/components/theme-provider";
import { TimeZoneCookie } from "@/components/time-zone-cookie";
import { Toaster } from "@/components/ui/toaster";
import { UserTimeZoneProvider } from "@/components/user-time-zone";
import { WebAnalytics } from "@/components/web-analytics";
import { aiDockFromStored } from "@/lib/ai/dock";
import { isAppAdmin } from "@/lib/app-admin";
import { getSessionUser, mustConfirmEmail } from "@/lib/auth";
import { siteVerification } from "@/lib/legal";
import { isMcpEnabled } from "@/lib/mcp/connect";
import { isMobileAppEnabled } from "@/lib/mobile/app";
import { parseWidth, SIDEBAR_LIMITS } from "@/lib/panel-resize";
import { parseSidebarProjects, SIDEBAR_COLLAPSED_COOKIE, SIDEBAR_PROJECTS_COOKIE, SIDEBAR_WIDTH_COOKIE } from "@/lib/sidebar-state";
import { getUserTimeZone } from "@/lib/user-time-server";
import { realtimeSettings } from "@/lib/realtime-core";
import { getWorkspaceNav } from "@/lib/workspace-nav";
import { isGoogleSignInEnabled } from "@/lib/google-auth";

export const metadata: Metadata = {
  title: "AI Multi",
  description: "AI productivity app for notes, tasks, and events.",
  applicationName: "AI Multi",
  appleWebApp: { capable: true, title: "AI Multi", statusBarStyle: "default" },
  // The logo (#770). The browser tab's is app/favicon.ico alone: an SVG would win over it
  // and look soft at tab sizes (docs/conventions.md).
  icons: { apple: "/icons/apple-touch-icon.png" },
  // Google Search Console's tag, once GOOGLE_SITE_VERIFICATION is set (#358).
  verification: siteVerification(process.env),
};

// Geist for the interface and Geist Mono for counts, times and keyboard hints (DES-08).
// next/font downloads them at build time and serves them from the app, so pages make no
// requests to Google, and its size-adjusted fallback keeps text from jumping as they load.
const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

// The installed app's title bar follows the canvas color of each theme.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f8f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0f0e" },
  ],
};

/** The app around the page, for whoever is signed in. */
async function drawApp(children: React.ReactNode) {
  const sessionUser = await getSessionUser();
  // An account whose email isn't confirmed yet only gets the "Check your email" page (#350).
  const awaitingEmailConfirmation = Boolean(sessionUser && mustConfirmEmail(sessionUser));
  // Only a yes or no reaches the browser, never ADMIN_EMAILS itself (#286).
  const currentUser = sessionUser && !awaitingEmailConfirmation ? { ...sessionUser, isAppAdmin: isAppAdmin(sessionUser) } : null;
  const [initialNav, cookieStore, timeZone] = await Promise.all([
    currentUser ? getWorkspaceNav(currentUser) : null,
    cookies(),
    getUserTimeZone(),
  ]);
  const sidebarCollapsed = cookieStore.get(SIDEBAR_COLLAPSED_COOKIE)?.value === "1";
  const sidebarWidth = parseWidth(cookieStore.get(SIDEBAR_WIDTH_COOKIE)?.value, SIDEBAR_LIMITS);
  const sidebarProjectsOpen = parseSidebarProjects(cookieStore.get(SIDEBAR_PROJECTS_COOKIE)?.value);

  return (
    <>
      <TimeZoneCookie refresh={Boolean(sessionUser)} />
      <ServiceWorkerRegistration signedIn={Boolean(currentUser)} />
      {/* Every tab shares the session: one opened for someone else after logging out or in elsewhere says so (#611). */}
      <SessionWatch user={sessionUser ? { id: sessionUser.id, isGuest: sessionUser.isGuest } : null} />
      <ThemeProvider>
        {/* Times render in the reader's zone, the same on the server and in the browser (#381). */}
        <UserTimeZoneProvider timeZone={timeZone}>
          {/* The AI chat (#308) sits above every page, so a conversation stays as people move around. Guests can't use it. */}
          <AiChatProvider enabled={Boolean(currentUser && !currentUser.isGuest)} initialDock={aiDockFromStored(sessionUser?.aiDock)}>
            <AppShell
              currentUser={currentUser}
              awaitingEmailConfirmation={awaitingEmailConfirmation}
              initialNav={initialNav}
              initialSidebarCollapsed={sidebarCollapsed}
              initialSidebarWidth={sidebarWidth}
              initialProjectsOpen={sidebarProjectsOpen}
              googleSignIn={Boolean(currentUser?.isGuest) && isGoogleSignInEnabled()}
              integrations={isMcpEnabled(process.env) || isMobileAppEnabled(process.env)}
              liveUpdates={realtimeSettings(process.env) !== null}
            >
              <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
            </AppShell>
          </AiChatProvider>
        </UserTimeZoneProvider>
        <Toaster />
      </ThemeProvider>
      {/* Anonymous visit counts (#428): production only, so previews, local servers and tests use none of
          the free 50,000 events a month, and never for the app's admins. */}
      {process.env.VERCEL_ENV === "production" && !currentUser?.isAppAdmin ? <WebAnalytics /> : null}
    </>
  );
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  let app: React.ReactNode = null;
  try {
    app = await drawApp(children);
  } catch (error) {
    // What Next.js throws for itself, such as that a page can't be drawn ahead of time, goes on to it.
    unstable_rethrow(error);
    console.error(error);
  }

  return (
    <html lang="en" suppressHydrationWarning className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="h-full flex flex-col bg-canvas text-ink">
        <ThemeInitScript />
        <SpeechInitScript />
        <LastShell>{app}</LastShell>
      </body>
    </html>
  );
}
