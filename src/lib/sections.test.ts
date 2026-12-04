import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanSectionName,
  groupTasksBySection,
  moveInOrder,
  nextSectionColor,
  parseDeletedSection,
  parseSectionOrder,
  SECTION_COLORS,
  SECTION_NAME_MAX,
  sectionColorName,
  sectionColorStyle,
  sectionNameKey,
  sortSections,
} from "./sections";

// Sections inside a project (#650): their names, colors, order, the tasks under each, and Undo's copy of one deleted.

test("a name is trimmed with its spaces collapsed, and up to 60 characters", () => {
  assert.equal(cleanSectionName("  Security  "), "Security");
  assert.equal(cleanSectionName("Customer\t \nsupport"), "Customer support");
  assert.equal(cleanSectionName("x".repeat(SECTION_NAME_MAX)), "x".repeat(SECTION_NAME_MAX));
  for (const bad of ["", "   ", "x".repeat(SECTION_NAME_MAX + 1), 7, null, undefined]) assert.equal(cleanSectionName(bad), null, String(bad));
});

test("names match whatever their case and spaces, so a project can't have Design twice", () => {
  assert.equal(sectionNameKey("Design"), sectionNameKey("  design "));
  assert.equal(sectionNameKey("Customer  Support"), sectionNameKey("customer support"));
  assert.notEqual(sectionNameKey("Design"), sectionNameKey("Designs"));
});

test("a new section takes the first color its project isn't using, then goes round again", () => {
  assert.equal(nextSectionColor([]), "rose");
  assert.equal(nextSectionColor(["rose"]), "violet");
  assert.equal(nextSectionColor(["violet", "rose", "amber"]), "blue");
  const all = SECTION_COLORS.map((color) => color.key);
  assert.equal(nextSectionColor(all), "rose");
  assert.equal(nextSectionColor([...all, "rose"]), "violet");
});

test("colors follow the theme, and an unknown one shows as slate", () => {
  assert.deepEqual(sectionColorStyle("teal"), { color: "var(--section-teal)", backgroundColor: "var(--section-teal-soft)" });
  assert.deepEqual(sectionColorStyle("magenta"), sectionColorStyle("slate"));
  assert.equal(sectionColorName("amber"), "Amber");
  assert.equal(sectionColorName("magenta"), "Slate");
});

test("sections go in their order; a new order names each of them once", () => {
  const sections = [
    { id: "b", position: 1 },
    { id: "a", position: 0 },
    { id: "c", position: 2 },
  ];
  assert.deepEqual(
    sortSections(sections).map((section) => section.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(parseSectionOrder(["c", "a", "b"], ["a", "b", "c"]), ["c", "a", "b"]);
  for (const bad of [["a", "b"], ["a", "b", "b"], ["a", "b", "d"], ["a", "b", 3], "a,b,c", null]) {
    assert.equal(parseSectionOrder(bad, ["a", "b", "c"]), null, JSON.stringify(bad));
  }
});

test("moving a section puts it at the place asked, within the list", () => {
  assert.deepEqual(moveInOrder(["a", "b", "c", "d"], "a", 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveInOrder(["a", "b", "c", "d"], "d", 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveInOrder(["a", "b", "c"], "b", 99), ["a", "c", "b"]);
  assert.deepEqual(moveInOrder(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
  assert.deepEqual(moveInOrder(["a", "b"], "z", 0), ["a", "b"]);
});

test("tasks group under their sections in the order given; none, or one that's gone, means no section", () => {
  const sections = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];
  const tasks = [
    { id: "t1", sectionId: "s2" },
    { id: "t2", sectionId: null },
    { id: "t3", sectionId: "s1" },
    { id: "t4", sectionId: "gone" },
    { id: "t5", sectionId: "s2" },
    { id: "t6" },
  ];
  const grouped = groupTasksBySection(tasks, sections);
  assert.deepEqual(
    grouped.loose.map((task) => task.id),
    ["t2", "t4", "t6"],
  );
  assert.deepEqual(
    grouped.sections.map(({ section, tasks: inSection }) => [section.id, inSection.map((task) => task.id)]),
    [
      ["s1", ["t3"]],
      ["s2", ["t1", "t5"]],
      ["s3", []],
    ],
  );
});

test("Undo's copy of a deleted section is checked before it comes back", () => {
  const deleted = { section: { id: "s1", name: " Design ", color: "violet", position: 2 }, taskIds: ["t1", "t2", "t1"] };
  assert.deepEqual(parseDeletedSection(deleted), {
    section: { id: "s1", name: "Design", color: "violet", position: 2 },
    taskIds: ["t1", "t2"],
  });
  assert.deepEqual(parseDeletedSection({ ...deleted, taskIds: [] })?.taskIds, []);
  const broken = [
    null,
    [],
    { taskIds: [] },
    { ...deleted, section: { ...deleted.section, id: "" } },
    { ...deleted, section: { ...deleted.section, name: "  " } },
    { ...deleted, section: { ...deleted.section, color: "magenta" } },
    { ...deleted, section: { ...deleted.section, position: -1 } },
    { ...deleted, section: { ...deleted.section, position: 1.5 } },
    { ...deleted, taskIds: "t1" },
    { ...deleted, taskIds: [7] },
    { ...deleted, taskIds: Array.from({ length: 5001 }, (_, index) => `t${index}`) },
  ];
  for (const value of broken) assert.equal(parseDeletedSection(value), null, JSON.stringify(value)?.slice(0, 80));
});
