import assert from "node:assert/strict";
import test from "node:test";
import { describeIssueCount, describeTooManyIssues, issuesIn, readIssueScope } from "./github-import-core";

test("a choice of issues is Open, Closed or Both", () => {
  assert.deepEqual(["open", "closed", "all", "both", "toString", "", null, 1].map(readIssueScope), ["open", "closed", "all", null, null, null, null, null]);
  const counts = { open: 96, closed: 231 };
  assert.deepEqual([issuesIn(counts, "open"), issuesIn(counts, "closed"), issuesIn(counts, "all")], [96, 231, 327]);
});

test("the count reads as a sentence would say it", () => {
  assert.equal(describeIssueCount({ open: 96, closed: 0 }, "open"), "96 open issues");
  assert.equal(describeIssueCount({ open: 0, closed: 1 }, "closed"), "1 closed issue");
  assert.equal(describeIssueCount({ open: 1_000, closed: 234 }, "all"), "1,234 issues");
  assert.equal(describeIssueCount({ open: 0, closed: 5 }, "open"), "No open issues");
  assert.equal(describeIssueCount({ open: 0, closed: 0 }, "all"), "No issues");
});

test("over 2,000 issues, it names the narrower choice that fits", () => {
  const limit = "One import takes up to 2,000 issues.";
  assert.equal(describeTooManyIssues({ open: 1_500, closed: 500 }, "all"), null);
  assert.equal(describeTooManyIssues({ open: 2_001, closed: 5 }, "closed"), null);
  assert.equal(describeTooManyIssues({ open: 1_500, closed: 501 }, "all"), `${limit} Import the open ones, then the closed ones.`);
  assert.equal(describeTooManyIssues({ open: 96, closed: 2_310 }, "all"), `${limit} Choose Open, which has 96.`);
  assert.equal(describeTooManyIssues({ open: 1_234, closed: 2_310 }, "closed"), `${limit} Choose Open, which has 1,234.`);
  assert.equal(describeTooManyIssues({ open: 3_000, closed: 40 }, "all"), `${limit} Choose Closed, which has 40.`);
  // Nothing narrower has any.
  assert.equal(describeTooManyIssues({ open: 0, closed: 2_310 }, "all"), limit);
  assert.equal(describeTooManyIssues({ open: 2_100, closed: 40 }, "open"), limit);
  assert.equal(describeTooManyIssues({ open: 2_100, closed: 2_310 }, "all"), limit);
});
