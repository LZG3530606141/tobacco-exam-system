// Only loaded by tests; record Nodemailer's outgoing messages without external delivery.
const assert = require("node:assert/strict");
const { appendFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const nodemailer = createRequire(require.resolve("../../server.js"))("nodemailer");
nodemailer.createTransport = (options) => {
  assert.equal(options.secure, true);
  assert.equal(options.port, 465);
  return {
    async sendMail(mail) {
      await appendFile(process.env.SMTP_TEST_OUTBOX, JSON.stringify(mail) + "\n", { mode: 0o600 });
      return { accepted: [mail.to] };
    },
  };
};
