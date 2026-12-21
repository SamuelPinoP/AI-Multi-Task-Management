// Firebase for the e2e server (#689): a service account whose key is made for this run only, and Firebase's
// stand-in (tests/e2e/fcm-stub.ts) on the E2E port + 1003, which takes the place of Google's token endpoint and FCM.
// scripts/run-playwright-e2e.mjs and playwright.config.ts both use it; nothing here is a secret.
import { generateKeyPairSync } from "node:crypto";

export const E2E_FIREBASE_PROJECT = "e2e-firebase";

/** Firebase's stand-in, on the E2E port + 1003. */
export function fcmStubUrl(e2ePort) {
  return `http://127.0.0.1:${Number(e2ePort) + 1003}`;
}

/** FIREBASE_SERVICE_ACCOUNT and FCM_API_URL for the e2e server: push messages on, sent to the stand-in. */
export function firebaseTestEnv(e2ePort) {
  const stub = fcmStubUrl(e2ePort);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
      type: "service_account",
      project_id: E2E_FIREBASE_PROJECT,
      private_key_id: "e2e",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      client_email: `push@${E2E_FIREBASE_PROJECT}.iam.gserviceaccount.com`,
      token_uri: `${stub}/token`,
    }),
    FCM_API_URL: stub,
  };
}
