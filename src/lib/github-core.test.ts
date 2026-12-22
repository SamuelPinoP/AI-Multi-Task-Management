import assert from "node:assert/strict";
import test from "node:test";
import {
  describeGithubProblem,
  githubProblemFor,
  needsGithubReconnect,
  parseGithubItemUrl,
  parseGithubRepo,
  summarizeGithubRepo,
  type GithubProblem,
} from "./github-core";

test("reads owner/name from what people paste", () => {
  assert.equal(parseGithubRepo("vercel/next.js"), "vercel/next.js");
  assert.equal(parseGithubRepo("  https://github.com/vercel/next.js  "), "vercel/next.js");
  assert.equal(parseGithubRepo("github.com/vercel/next.js/pulls?q=is%3Aopen"), "vercel/next.js");
  assert.equal(parseGithubRepo("https://www.github.com/SamuelPinoP/AI-Multi-Task-Management.git"), "SamuelPinoP/AI-Multi-Task-Management");
  assert.equal(parseGithubRepo("git@github.com:octo-org/hello_world.git"), "octo-org/hello_world");
  assert.equal(parseGithubRepo("https://github.com/octo-org/repo#readme"), "octo-org/repo");
});

test("refuses anything that isn't a GitHub repository", () => {
  for (const input of [
    "",
    "   ",
    "vercel",
    "https://gitlab.com/group/project",
    "https://github.com/vercel",
    "-bad/name",
    "owner/..",
    "owner/name with spaces",
    "../../etc/passwd",
    "a".repeat(40) + "/repo",
    null,
    42,
  ]) {
    assert.equal(parseGithubRepo(input), null, String(input));
  }
});

test("reads a pull request's or an issue's address as people copy it", () => {
  const pull = { repo: "acme/plans", kind: "PULL_REQUEST", number: 12 };
  assert.deepEqual(parseGithubItemUrl("https://github.com/acme/plans/pull/12"), pull);
  assert.deepEqual(parseGithubItemUrl("  https://github.com/acme/plans/pull/12/files#diff-1  "), pull);
  assert.deepEqual(parseGithubItemUrl("github.com/acme/plans/pull/12?w=1"), pull);
  assert.deepEqual(parseGithubItemUrl("https://www.github.com/acme/plans/issues/7#issuecomment-3"), { repo: "acme/plans", kind: "ISSUE", number: 7 });
  for (const input of [
    "",
    "#12",
    "acme/plans#12",
    "https://github.com/acme/plans",
    "https://github.com/acme/plans/pulls",
    "https://github.com/acme/plans/pull/12x",
    "https://github.com/acme/plans/pull/0",
    "https://github.com/acme/plans/pull/1234567890",
    "https://github.com/acme/../pull/12",
    "https://gitlab.com/acme/plans/pull/12",
    "https://github.com.example.com/acme/plans/pull/12",
    "javascript:alert(1)//github.com/acme/plans/pull/12",
    null,
    12,
  ]) {
    assert.equal(parseGithubItemUrl(input), null, String(input));
  }
});

const repoJson = {
  full_name: "Octo/Roadmap",
  html_url: "https://github.com/Octo/Roadmap",
  description: "  A demo  ",
  stargazers_count: 7,
  forks_count: 2,
  open_issues_count: 3,
  pushed_at: "2026-10-20T15:00:00Z",
  archived: false,
};

test("shapes GitHub's answers: issues without pull requests, newest few", () => {
  const pull = { number: 12, title: "Add sharing", html_url: "https://github.com/Octo/Roadmap/pull/12", user: { login: "sam" }, updated_at: "2026-10-20T15:00:00Z", draft: true, pull_request: {} };
  const issue = (number: number) => ({ number, title: `Issue ${number}`, html_url: `https://github.com/Octo/Roadmap/issues/${number}`, user: { login: "dana" }, updated_at: "2026-10-19T10:00:00Z" });
  const summary = summarizeGithubRepo("octo/roadmap", repoJson, [pull], [pull, ...[1, 2, 3, 4, 5, 6].map(issue)]);
  assert.equal(summary.repo, "Octo/Roadmap");
  assert.equal(summary.description, "A demo");
  assert.equal(summary.private, false);
  assert.equal(summary.stars, 7);
  assert.equal(summary.openItems, 3);
  assert.deepEqual(summary.pulls, [{ number: 12, title: "Add sharing", url: "https://github.com/Octo/Roadmap/pull/12", author: "sam", updatedAt: "2026-10-20T15:00:00Z", draft: true }]);
  assert.deepEqual(
    summary.issues.map((item) => item.number),
    [1, 2, 3, 4, 5],
  );
});

test("never links outside github.com, and survives odd answers", () => {
  const summary = summarizeGithubRepo(
    "octo/roadmap",
    { ...repoJson, full_name: "<script>", html_url: "javascript:alert(1)", stargazers_count: -1, description: "" },
    [{ number: 1, title: "x", html_url: "https://evil.example/1" }, { title: "no number" }, { number: 2 }],
    "not a list" as unknown as [],
  );
  assert.equal(summary.repo, "octo/roadmap");
  assert.equal(summary.url, "https://github.com/octo/roadmap");
  assert.equal(summary.stars, 0);
  assert.equal(summary.description, null);
  assert.deepEqual(summary.pulls.map((item) => item.url), ["https://github.com/octo/roadmap/issues/1"]);
  assert.deepEqual(summary.issues, []);
});

test("explains GitHub's errors", () => {
  assert.equal(githubProblemFor(404), "not-found");
  assert.equal(githubProblemFor(403), "rate-limited");
  assert.equal(githubProblemFor(429), "rate-limited");
  assert.equal(githubProblemFor(502), "unavailable");
  assert.match(describeGithubProblem("not-found", "octo/x"), /octo\/x/);
});

test("a broken connection asks for a new one; anything else passes by itself (#487)", () => {
  const broken: GithubProblem[] = ["uninstalled", "suspended", "not-included"];
  for (const problem of broken) {
    assert.equal(needsGithubReconnect(problem), true, problem);
    assert.match(describeGithubProblem(problem, "acme/plans"), /AI Multi .*acme\/plans/);
  }
  const passing: GithubProblem[] = ["not-found", "rate-limited", "unavailable"];
  for (const problem of passing) assert.equal(needsGithubReconnect(problem), false, problem);
  assert.equal(needsGithubReconnect(undefined), false);
});
