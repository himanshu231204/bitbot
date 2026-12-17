// Keeps the repository's labels in step with .github/labels.json. Used by
// .github/workflows/labels.yml; pure, so tests/repo can check it.
// GitHub label names are case-insensitive, so names are matched that way.
// Labels on GitHub that the file doesn't list are reported, never deleted.
const HEX = /^[0-9a-f]{6}$/i;

const key = (name) => name.trim().toLowerCase();

// Problems with the label file itself. An empty list means it is fine.
export function checkLabels(labels) {
  if (!Array.isArray(labels)) return ["labels.json must be a list of labels"];
  const problems = [];
  const seen = new Set();
  for (const [i, label] of labels.entries()) {
    const where = label?.name ? `"${label.name}"` : `entry ${i}`;
    if (typeof label?.name !== "string" || !label.name.trim()) {
      problems.push(`${where} has no name`);
      continue;
    }
    if (label.name.length > 50) problems.push(`${where} is longer than 50 characters`);
    if (!HEX.test(label.color ?? "")) problems.push(`${where} needs a 6-digit hex color without #`);
    if (typeof label.description !== "string" || !label.description.trim()) {
      problems.push(`${where} has no description`);
    } else if (label.description.length > 100) {
      problems.push(`${where} has a description longer than 100 characters`);
    }
    if (seen.has(key(label.name))) problems.push(`${where} is listed twice`);
    seen.add(key(label.name));
  }
  return problems;
}

// What to change on GitHub: labels to create, labels to update and names on
// GitHub that the file doesn't list. An update is shaped for the REST API
// (issues.updateLabel): `name` is the label's current name, `new_name` the
// name it should have.
export function planLabelSync(existing, wanted) {
  const current = new Map(existing.map((l) => [key(l.name), l]));
  const listed = new Set(wanted.map((l) => key(l.name)));
  const create = [];
  const update = [];
  for (const label of wanted) {
    const have = current.get(key(label.name));
    const want = {
      name: label.name,
      color: label.color.toLowerCase(),
      description: label.description,
    };
    if (!have) {
      create.push(want);
    } else if (
      have.name !== want.name ||
      (have.color ?? "").toLowerCase() !== want.color ||
      (have.description ?? "") !== want.description
    ) {
      update.push({
        name: have.name, // current name; the API renames it to new_name
        new_name: want.name,
        color: want.color,
        description: want.description,
      });
    }
  }
  const unlisted = existing.filter((l) => !listed.has(key(l.name))).map((l) => l.name);
  return { create, update, unlisted };
}
