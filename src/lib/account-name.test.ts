import assert from "node:assert/strict";
import test from "node:test";
import { accountName } from "./account-name";

test("an account is shown by its name, or its username without one, or its address without either (#760)", () => {
  const ana = { email: "ana@example.com", name: "Ana Ruiz", username: "ana_r" };
  assert.equal(accountName(ana), "Ana Ruiz");
  assert.equal(accountName({ ...ana, name: "  Ana Ruiz " }), "Ana Ruiz");
  assert.equal(accountName({ ...ana, name: null }), "ana_r");
  assert.equal(accountName({ ...ana, name: "   " }), "ana_r");
  // Made with Google, which gave no name, and no username picked yet.
  assert.equal(accountName({ ...ana, name: null, username: null }), "ana@example.com");
});
