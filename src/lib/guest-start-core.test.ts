import assert from "node:assert/strict";
import test from "node:test";
import { guestStartRefusal } from "./guest-start-core";

const browser = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

function headers(values: Record<string, string>) {
  return new Headers({ host: "app.example", "user-agent": browser, ...values });
}

test("starts a guest workspace for this site's own page", () => {
  assert.equal(guestStartRefusal(true, headers({ "sec-fetch-site": "same-origin" })), null);
  // Older browsers send no Sec-Fetch-Site, only an Origin, which must be this host.
  assert.equal(guestStartRefusal(true, headers({ origin: "https://app.example" })), null);
});

test("refuses while guest workspaces are off, before anything else", () => {
  assert.equal(guestStartRefusal(false, headers({ "sec-fetch-site": "same-origin" })), "guest-disabled");
  assert.equal(guestStartRefusal(false, headers({ "sec-fetch-site": "cross-site" })), "guest-disabled");
});

test("refuses other sites, and requests that don't say where they come from", () => {
  assert.equal(guestStartRefusal(true, headers({ "sec-fetch-site": "cross-site" })), "cross-site");
  assert.equal(guestStartRefusal(true, headers({ "sec-fetch-site": "same-site" })), "cross-site");
  assert.equal(guestStartRefusal(true, headers({ origin: "https://elsewhere.example" })), "cross-site");
  assert.equal(guestStartRefusal(true, headers({})), "cross-site");
});

test("refuses crawlers, link previews and page audits that run scripts", () => {
  for (const userAgent of [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome-Lighthouse",
  ]) {
    assert.equal(guestStartRefusal(true, headers({ "sec-fetch-site": "same-origin", "user-agent": userAgent })), "automated", userAgent);
  }
});
