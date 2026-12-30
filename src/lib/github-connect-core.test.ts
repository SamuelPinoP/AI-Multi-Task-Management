import assert from "node:assert/strict";
import test from "node:test";
import { describeGithubArrival, orderGithubChoices, readGithubArrival, readGithubChoices, readGithubTrip, type GithubTrip } from "./github-connect-core";

test("a trip to GitHub survives its cookie, and nothing else passes for one (#487)", () => {
  const trip: GithubTrip = { step: "account", state: "s", codeVerifier: "v", projectId: "p1", userId: "u1", installed: false };
  assert.deepEqual(readGithubTrip(JSON.stringify(trip)), trip);
  assert.deepEqual(readGithubTrip(JSON.stringify({ ...trip, step: "install", installed: true })), { ...trip, step: "install", installed: true });
  assert.deepEqual(readGithubTrip(JSON.stringify({ ...trip, again: true })), { ...trip, again: true });
  assert.equal(readGithubTrip(undefined), null);
  assert.equal(readGithubTrip("not json"), null);
  assert.equal(readGithubTrip("null"), null);
  for (const broken of [{ step: "elsewhere" }, { state: "" }, { codeVerifier: 1 }, { projectId: undefined }, { userId: null }, { installed: "yes" }, { again: "yes" }]) {
    assert.equal(readGithubTrip(JSON.stringify({ ...trip, ...broken })), null, JSON.stringify(broken));
  }
});

test("the stored list gives back only repositories", () => {
  const choice = { id: "9001", name: "acme/plans", private: true, installationId: "501" };
  assert.deepEqual(readGithubChoices([choice, null, "acme/other", { ...choice, id: 9001 }, { ...choice, private: "yes" }, { ...choice, installationId: undefined }]), [choice]);
  assert.deepEqual(readGithubChoices({}), []);
  assert.deepEqual(readGithubChoices(null), []);
});

test("the picker starts with the project's repository, then the one with its name", () => {
  const choices = ["acme/All-Floors", "acme/atlas", "mona/all_floors", "mona/plans"].map((name) => ({ name }));
  const order = (current: string | null, projectName: string) => orderGithubChoices(choices, { current, projectName }).map(({ name }) => name);
  assert.deepEqual(order("Mona/Plans", "All floors!"), ["mona/plans", "acme/All-Floors", "mona/all_floors", "acme/atlas"]);
  assert.deepEqual(order(null, "Atlas"), ["acme/atlas", "acme/All-Floors", "mona/all_floors", "mona/plans"]);
  // A name with nothing to compare, and one that only starts the same, change nothing.
  for (const name of ["", "🚀", "All"]) assert.deepEqual(order(null, name), choices.map((choice) => choice.name), name);
});

test("the address says how a trip ended only in words the app wrote", () => {
  assert.equal(readGithubArrival("choose"), "choose");
  assert.equal(readGithubArrival("cancelled"), "cancelled");
  for (const value of [undefined, "", "anything", "toString", ["choose"]]) assert.equal(readGithubArrival(value), null);
  assert.equal(describeGithubArrival("choose"), "");
  assert.equal(describeGithubArrival(null), "");
  assert.match(describeGithubArrival("requested"), /owners to approve/);
  assert.match(describeGithubArrival("unverified"), /confirm your email address/);
});
