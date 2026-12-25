import { describe, expect, it } from "vitest";
import { buildAppointmentConfirmationEmail, buildAppointmentReminderEmail } from "./templates.js";

/**
 * THE PRICE, AND THE SHOP'S OWN WORDS, on the confirmation and reminder
 * emails. A barber: "I need that email to have the price of their service,
 * since not everyone has the app", and "a way to customize the email".
 */
const base = {
  firstName: "Casey",
  shopName: "Sample Studio",
  serviceName: "Standard visit",
  // 1:40 PM in New York.
  startsAt: new Date("2026-12-17T18:40:00Z"),
  timezone: "America/New_York",
  staffName: "Sam",
  manageToken: "tok_123",
};
const builders = [
  ["confirmation", buildAppointmentConfirmationEmail],
  ["reminder", buildAppointmentReminderEmail],
] as const;

for (const [name, build] of builders) {
  describe(`the price on the ${name} email`, () => {
    it("🔴 says it, in the HTML and the text", () => {
      const email = build({ ...base, price: { totalCents: 6000 } });
      expect(email.html).toContain(">Price</div>");
      expect(email.html).toContain(">$60</div>");
      expect(email.text).toContain("Price: $60\n");
    });

    it("keeps its cents", () => {
      expect(build({ ...base, price: { totalCents: 2250 } }).text).toContain("Price: $22.50\n");
    });

    it("🔴 paid in full online: says so, and asks for nothing more", () => {
      const email = build({ ...base, price: { totalCents: 6000, paidOnlineCents: 6000, remainingCents: 0 } });
      expect(email.html).toContain("Paid online");
      expect(email.text).toContain("Price: $60 (Paid online)");
      expect(email.html).not.toContain("left to pay");
    });

    it("🔴 a deposit: what is paid and what is left", () => {
      const email = build({ ...base, price: { totalCents: 6000, paidOnlineCents: 2000, remainingCents: 4000 } });
      expect(email.html).toContain("$20 paid online, $40 left to pay");
      expect(email.text).toContain("Price: $60 ($20 paid online, $40 left to pay)");
    });

    it("🔴 a deposit online and the rest in person: paid, never 'paid online'", () => {
      const price = { totalCents: 10000, paidOnlineCents: 2000, paidInPersonCents: 8000, remainingCents: 0 };
      expect(build({ ...base, price }).text).toContain("Price: $100 (Paid)");
    });

    it("🔴 nothing left to pay is not proof it was all paid", () => {
      // The in-person half was refunded, or let go: $20 is all we hold.
      const price = { totalCents: 10000, paidOnlineCents: 2000, paidInPersonCents: 0, remainingCents: 0 };
      expect(build({ ...base, price }).text).toContain("Price: $100 ($20 paid online)");
    });

    it("names the extras already inside the total", () => {
      const email = build({ ...base, price: { totalCents: 7500, addOns: ["Beard <b>trim</b>"] } });
      expect(email.html).toContain("Includes Beard &lt;b&gt;trim&lt;/b&gt;");
      expect(email.text).toContain("Price: $75 (Includes Beard <b>trim</b>)");
    });

    it("no price: no line and no empty heading", () => {
      for (const price of [null, undefined]) {
        const email = build({ ...base, price });
        expect(email.html).not.toContain(">Price</div>");
        expect(email.text).not.toContain("Price:");
      }
    });
  });

  describe(`the shop's own words on the ${name} email`, () => {
    const wording = {
      subject: "{firstName}, see you {day}",
      message: "Hey {firstName}!\nYour {service} with {staff} is at {time}. - {shop}",
    };

    it("🔴 replaces our subject and opening, filled in for this client", () => {
      const email = build({ ...base, wording });
      expect(email.subject).toBe("Casey, see you Thu, Dec 17");
      expect(email.html).toContain("Hey Casey!<br>Your Standard visit with Sam is at 1:40 PM. - Sample Studio");
      expect(email.html).not.toContain("Here are the details");
      expect(email.html).not.toContain("this is a reminder");
    });

    it("🔴 a message that names nothing still says what, when and how to change it", () => {
      const email = build({ ...base, wording: { message: "Thanks!" }, price: { totalCents: 6000 } });
      for (const part of [email.html, email.text]) {
        expect(part).toContain("Thanks!");
        expect(part).toContain("Standard visit");
        expect(part).toContain("Thu, Dec 17, 1:40 PM");
        expect(part).toContain("$60");
        expect(part).toContain("/book/manage/tok_123");
      }
    });

    it("🔴 their words and the client's name are text, never markup", () => {
      const email = build({
        ...base,
        firstName: "<img src=x>",
        wording: { message: `<a href="https://evil.example">win</a> {firstName}` },
      });
      expect(email.html).not.toContain('<a href="https://evil.example"');
      expect(email.html).not.toContain("<img src=x>");
      expect(email.html).toContain("&lt;img src=x&gt;");
    });

    it("🔴 a line break in a client's name can't add a mail header", () => {
      const email = build({ ...base, firstName: "Casey\r\nBcc: x@example.test", wording });
      expect(email.subject).not.toMatch(/[\r\n]/);
    });

    it("blank wording is our wording, letter for letter", () => {
      const ours = build(base);
      for (const blank of [null, { subject: "  ", message: "\n" }, { subject: null, message: null }]) {
        expect(build({ ...base, wording: blank })).toEqual(ours);
      }
    });

    it("a client with no first name reads 'there'", () => {
      expect(build({ ...base, firstName: null, wording: { message: "Hi {firstName}" } }).html).toContain("Hi there");
    });
  });
}

describe("our own wording has not changed", () => {
  it("confirmation and reminder", () => {
    const c = buildAppointmentConfirmationEmail(base);
    expect(c.subject).toBe("Booking confirmed: Standard visit at Sample Studio");
    expect(c.html).toContain("Hi Casey, your appointment is confirmed. Here are the details:");
    expect(c.text).toContain(
      "Hi Casey, your Standard visit at Sample Studio with Sam is booked for Thu, Dec 17, 1:40 PM.",
    );
    const r = buildAppointmentReminderEmail(base);
    expect(r.subject).toBe("Reminder: Standard visit at Sample Studio");
    expect(r.html).toContain("Hi Casey, this is a reminder about your upcoming appointment:");
  });
});

describe("a moved booking", () => {
  it("🔴 says it moved, in our words - custom wording would hide the new time", () => {
    const email = buildAppointmentConfirmationEmail({
      ...base,
      moved: true,
      wording: { subject: "You're booked!", message: "See you soon" },
      price: { totalCents: 6000 },
    });
    expect(email.subject).toBe("Your appointment moved: Thu, Dec 17 at 1:40 PM");
    expect(email.html).toContain("your appointment has moved");
    // Both halves: some inboxes show only the plain text.
    expect(email.html).not.toContain("See you soon");
    expect(email.text).not.toContain("See you soon");
    expect(email.text).toContain("has moved. It's now Thu, Dec 17 at 1:40 PM");
    // The price at the new time still belongs on it.
    expect(email.html).toContain(">$60</div>");
  });
});

describe("a party", () => {
  const group = { count: 3, lines: ["Casey - 1:40 PM", "Drew - 2:10 PM", "Lee - 2:40 PM"] };

  it("keeps its own subject and opening when the shop changed nothing", () => {
    const email = buildAppointmentConfirmationEmail({ ...base, group });
    expect(email.subject).toBe("Booking confirmed: 3 appointments at Sample Studio");
    expect(email.html).toContain("your group is confirmed. Here is the whole visit:");
  });

  it("🔴 {service} is the whole party, not the first person's service", () => {
    const email = buildAppointmentConfirmationEmail({
      ...base,
      group,
      wording: { subject: "Your {service} on {day}", message: "All set for {service}." },
      price: { totalCents: 18000, label: "Price for all 3" },
    });
    expect(email.subject).toBe("Your 3 appointments on Thu, Dec 17");
    expect(email.html).toContain("All set for 3 appointments.");
    expect(email.html).toContain("Drew - 2:10 PM");
    expect(email.html).toContain("Price for all 3");
    expect(email.text).toContain("Price for all 3: $180");
  });
});
