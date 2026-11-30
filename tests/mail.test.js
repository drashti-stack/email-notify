import assert from "node:assert/strict";
import test from "node:test";
import { buildMessage, deliverBatch } from "../lib/deliver.js";
import { parsePeople, personalize } from "../lib/people.js";

const settings = {
  host: "127.0.0.1",
  port: 1025,
  security: "none",
  user: "",
  password: "",
  fromEmail: "you@example.com",
  fromName: "Avery Stone",
};

test("pasted lines become separate companies", () => {
  const { people, skipped } = parsePeople([
    "# skip",
    "careers@northwind.example",
    "Northwind, jobs@northwind.example",
    "Acme <jobs@acme.example>",
    "not an email",
    "CAREERS@northwind.example",
  ].join("\n"));
  assert.deepEqual(people.map((person) => [person.name, person.email]), [
    ["", "careers@northwind.example"],
    ["Northwind", "jobs@northwind.example"],
    ["Acme", "jobs@acme.example"],
  ]);
  assert.equal(skipped.length, 2);
});

test("each company gets only its own message and the same resume", () => {
  const companies = [
    { name: "Northwind", email: "jobs@northwind.example" },
    { name: "Acme", email: "jobs@acme.example" },
  ];
  const attachment = {
    filename: "Avery-Stone-Resume.pdf",
    contentType: "application/pdf",
    data: Buffer.from("%PDF-1.4 resume"),
  };
  const messages = companies.map((company) => buildMessage({
    settings,
    company,
    subject: "Resume for {{company}}",
    body: "I am applying to {{company}}.",
    attachment,
    others: companies.filter((item) => item.email !== company.email).map((item) => item.email),
  }));
  assert.equal(messages[0].to, "Northwind <jobs@northwind.example>");
  assert.equal(messages[0].subject, "Resume for Northwind");
  assert.equal(messages[0].cc, undefined);
  assert.equal(messages[0].bcc, undefined);
  assert.match(messages[0].text, /Northwind/);
  assert.doesNotMatch(messages[0].text, /Acme/);
  assert.equal(messages[0].attachments[0].filename, "Avery-Stone-Resume.pdf");
  assert.equal(messages[1].attachments[0].content.toString(), "%PDF-1.4 resume");
  assert.equal(messages[1].to, "Acme <jobs@acme.example>");
  assert.doesNotMatch(`${messages[1].from}\n${messages[1].to}\n${messages[1].subject}`, /northwind/i);
});

test("a subject that names another company is not handed to the mail server", async () => {
  const sent = [];
  const results = await deliverBatch({
    settings,
    companies: [
      { name: "Northwind", email: "jobs@northwind.example" },
      { name: "Acme", email: "jobs@acme.example" },
    ],
    subject: "Resume for jobs@acme.example and jobs@northwind.example",
    body: "Hello {{company}}",
    transport: { sendMail: async (mail) => sent.push(mail) },
  });
  assert.equal(sent.length, 0);
  assert.equal(results.length, 2);
  assert.equal(results.every((result) => result.ok === false), true);
});

test("company token fills only that company", () => {
  assert.equal(
    personalize("Hello {{company}}", { name: "Northwind", email: "jobs@northwind.example" }),
    "Hello Northwind",
  );
});
