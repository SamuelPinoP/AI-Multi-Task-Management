// Fails when a server function's file trace includes the docs, the tests or the CI files: the sign that a
// file-system call with a path the build can't follow made it trace the whole project into that function
// (#662). Vercel keeps every deployment's functions, and Hobby allows 10 GB of them. Run after a build.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const server = path.join(root, ".next", "server");
const neverNeeded = ["docs/", "tests/", ".github/"];
const slash = (file) => file.split(path.sep).join("/");

if (!existsSync(server)) {
  console.error("No .next/server folder: run `npm run build` first.");
  process.exit(1);
}

const traces = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".nft.json")) traces.push(full);
  }
})(server);

const problems = [];
for (const trace of traces) {
  const { files } = JSON.parse(readFileSync(trace, "utf8"));
  const found = files
    .map((file) => slash(path.relative(root, path.resolve(path.dirname(trace), file))))
    .filter((file) => neverNeeded.some((folder) => file.startsWith(folder)));
  if (found.length) problems.push({ name: slash(path.relative(server, trace)).replace(/\.nft\.json$/, ""), found });
}

if (problems.length) {
  for (const { name, found } of problems) {
    console.error(`${name} packs ${found.length} files no function needs, such as ${found.slice(0, 3).join(", ")}.`);
  }
  console.error(
    "A file-system call whose path the build can't follow, such as path.join(process.cwd(), key), traces the whole project into its function. Spell the folder out: path.join(process.cwd(), \"backups\", \"database\", name).",
  );
  process.exit(1);
}

if (traces.length === 0) {
  console.error("No function traces found in .next/server: did the build change where it writes them?");
  process.exit(1);
}

console.log(`${traces.length} function traces checked: none packs docs/, tests/ or .github/.`);
