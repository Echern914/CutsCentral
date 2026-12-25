import { describe, expect, it } from "vitest";
import {
  CLIENT_EMAIL_KINDS,
  DEFAULT_CLIENT_EMAILS,
  EMAIL_MESSAGE_MAX,
  EMAIL_SUBJECT_MAX,
  EMAIL_TOKENS,
  fillEmailTokens,
  normalizeEmailMessage,
  normalizeEmailSubject,
  unknownEmailTokens,
  type EmailTokenValues,
} from "./clientEmails.js";

const values: EmailTokenValues = {
  firstName: "Casey",
  service: "Standard visit",
  staff: "Sam",
  day: "Fri, Dec 25",
  time: "1:40 PM",
  shop: "Sample Studio",
};

describe("filling the tokens in", () => {
  it("🔴 every token offered is one that gets filled", () => {
    for (const { token } of EMAIL_TOKENS) {
      expect(unknownEmailTokens(token)).toEqual([]);
      expect(fillEmailTokens(token, values)).not.toContain("{");
    }
  });

  it("fills several, in place", () => {
    expect(fillEmailTokens("{firstName}, see you {day} at {time}", values)).toBe(
      "Casey, see you Fri, Dec 25 at 1:40 PM",
    );
  });

  it("typed by hand: case and stray spaces don't matter", () => {
    expect(fillEmailTokens("Hi {firstname} / { Shop }", values)).toBe("Hi Casey / Sample Studio");
    expect(unknownEmailTokens("Hi {FIRSTNAME}")).toEqual([]);
  });

  it("🔴 a client's own text is never read as a template", () => {
    expect(fillEmailTokens("Hi {firstName}", { ...values, firstName: "{shop}" })).toBe("Hi {shop}");
    // String.replace's own specials, in a value.
    expect(fillEmailTokens("Hi {firstName}", { ...values, firstName: "$& $1" })).toBe("Hi $& $1");
  });
});

describe("unknown tokens", () => {
  it("🔴 names each one once, as typed", () => {
    expect(unknownEmailTokens("Hi {name}, {price} {name} {shop}")).toEqual(["{name}", "{price}"]);
    expect(unknownEmailTokens("{}")).toEqual(["{}"]);
  });

  it("🔴 a token that lost a brace is caught: it would go out exactly like that", () => {
    expect(unknownEmailTokens("Hi {firstName, your appointment is confirmed.")).toEqual(["{firstName,"]);
    expect(unknownEmailTokens("Hi firstName}, see you {day}")).toEqual(["firstName}"]);
    // One dropped inside another.
    expect(unknownEmailTokens("Hi {first{day}Name}")).toEqual(["{first", "Name}"]);
  });

  it("plain text, a smiley and nothing at all are fine", () => {
    for (const t of ["See you soon", "See you soon :}", "", null, undefined]) expect(unknownEmailTokens(t)).toEqual([]);
  });
});

describe("cleaning what the owner typed", () => {
  it("🔴 a subject is one line - no control character survives into a mail header", () => {
    expect(normalizeEmailSubject("  You're in!\r\nBcc: someone@example.test ")).toBe(
      "You're in! Bcc: someone@example.test",
    );
  });

  it("blank is null: our wording", () => {
    for (const raw of ["", "   ", "\n\t", null, undefined]) {
      expect(normalizeEmailSubject(raw)).toBeNull();
      expect(normalizeEmailMessage(raw)).toBeNull();
    }
  });

  it("a message keeps its paragraphs", () => {
    expect(normalizeEmailMessage(" Hi.\r\n\r\n\r\n\r\nSee you. ")).toBe("Hi.\n\nSee you.");
  });
});

describe("our own wording", () => {
  it("fits its own limits and uses only tokens we fill", () => {
    for (const kind of CLIENT_EMAIL_KINDS) {
      const d = DEFAULT_CLIENT_EMAILS[kind];
      expect(d.subject.length).toBeLessThanOrEqual(EMAIL_SUBJECT_MAX);
      expect(d.message.length).toBeLessThanOrEqual(EMAIL_MESSAGE_MAX);
      expect(unknownEmailTokens(d.subject + d.message)).toEqual([]);
    }
  });
});
