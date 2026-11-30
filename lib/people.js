const EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export function oneLine(value) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

export function validEmail(value) {
  const text = oneLine(value).toLowerCase();
  return Boolean(text) && text.length <= 254 && EMAIL_RE.test(text);
}

export function parseLine(line) {
  const text = oneLine(line);
  if (!text) return { person: null, error: null };
  let name = "";
  let email = "";
  const bracket = text.match(/^(.*)<([^<>]+)>$/);
  if (bracket) {
    name = bracket[1].trim().replace(/^"|"$/g, "");
    email = bracket[2].trim();
  } else {
    const parts = text.split(",").map((part) => part.trim()).filter(Boolean);
    const emails = parts.filter((part) => validEmail(part));
    if (emails.length === 1) {
      email = emails[0];
      name = parts.filter((part) => part.toLowerCase() !== email.toLowerCase()).join(" ");
    } else {
      return { person: null, error: "Use one email address, or a company and an email." };
    }
  }
  email = email.toLowerCase();
  name = oneLine(name).slice(0, 100);
  if (!validEmail(email)) return { person: null, error: "That email address does not look complete." };
  return { person: { name, email }, error: null };
}

export function parsePeople(text) {
  const people = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = oneLine(raw);
    if (!line || line.startsWith("#")) continue;
    const { person, error } = parseLine(line);
    if (error) {
      skipped.push({ line, reason: error });
      continue;
    }
    if (seen.has(person.email)) {
      skipped.push({ line, reason: "That address is repeated in this paste." });
      continue;
    }
    seen.add(person.email);
    people.push(person);
  }
  return { people, skipped };
}

export function displayName(person) {
  const name = oneLine(person?.name || "");
  if (name) return name;
  const local = String(person?.email || "").split("@")[0] || "";
  const pretty = local.replace(/[._+\-]+/g, " ").trim();
  return pretty ? pretty.replace(/\b\w/g, (letter) => letter.toUpperCase()) : "there";
}

export function personalize(template, person) {
  const name = displayName(person);
  return String(template || "")
    .replaceAll("{{company}}", name)
    .replaceAll("{{name}}", name)
    .replaceAll("{{email}}", person.email);
}

export function textToHtml(text) {
  const blocks = String(text || "")
    .split(/\n\n/)
    .map((paragraph) => {
      const lines = paragraph
        .split("\n")
        .map((line) => escapeHtml(line))
        .join("<br>");
      return lines ? `<p style="margin:0 0 16px">${lines}</p>` : "";
    })
    .filter(Boolean)
    .join("");
  return `<!DOCTYPE html><html><body style="margin:0;padding:28px;background:#f7f2ea;color:#1a1714;font-family:Georgia,serif;font-size:16px;line-height:1.55">${blocks || "<p></p>"}</body></html>`;
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
