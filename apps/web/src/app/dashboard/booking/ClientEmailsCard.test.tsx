import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEFAULT_CLIENT_EMAILS } from "@chairback/config/clientEmails";
import type { ClientEmailSettings } from "./actions";

const a = vi.hoisted(() => ({
  save: vi.fn(async (_i: unknown) => ({ ok: true })),
  preview: vi.fn(async (_i: unknown): Promise<{ subject: string; html: string } | null> => null),
}));
vi.mock("./actions", () => ({ saveClientEmailsAction: a.save, previewClientEmailAction: a.preview }));

const { ClientEmailsCard } = await import("./ClientEmailsCard");

/** EMAILS TO CLIENTS (a barber: "a way to customize the email, similar to Acuity"). */

const NOTHING: ClientEmailSettings = {
  confirmEmailSubject: null,
  confirmEmailMessage: null,
  reminderEmailSubject: null,
  reminderEmailMessage: null,
  emailShowPrice: true,
};
const open = (over: Partial<ClientEmailSettings> = {}) =>
  render(<ClientEmailsCard initial={{ ...NOTHING, ...over }} toast={vi.fn()} />);

const subject = () => screen.getByLabelText("Subject") as HTMLInputElement;
const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const price = () => screen.getByRole("checkbox", { name: /Show the price/ }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: /Save emails|Saving/ }) as HTMLButtonElement;
const tab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  a.save.mockReset();
  a.save.mockResolvedValue({ ok: true });
  a.preview.mockReset();
  a.preview.mockResolvedValue({ subject: "Booking confirmed", html: "<p>hello</p>" });
});

describe("what the card opens with", () => {
  it("🔴 the wording being sent today, with nothing to save", () => {
    open();
    expect(subject().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.subject);
    expect(message().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.message);
    expect(price().checked).toBe(true);
    expect(saveButton().disabled).toBe(true);
    tab("Reminder");
    expect(subject().value).toBe(DEFAULT_CLIENT_EMAILS.reminder.subject);
  });

  it("their own, once they have some", () => {
    open({ confirmEmailSubject: "You're in", emailShowPrice: false });
    expect(subject().value).toBe("You're in");
    expect(message().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.message);
    expect(price().checked).toBe(false);
  });
});

describe("saving", () => {
  it("🔴 sends only the field they changed, cleaned", async () => {
    open();
    fireEvent.change(subject(), { target: { value: "  You're in, {firstName}  " } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(a.save).toHaveBeenCalledWith({ confirmEmailSubject: "You're in, {firstName}" }),
    );
    expect(await screen.findByText("Saved. Emails sent from now on use this.")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
  });

  it("🔴 changes to both emails go together: switching tabs loses nothing", async () => {
    open();
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    tab("Reminder");
    fireEvent.change(message(), { target: { value: "See you soon!" } });
    tab("Confirmation");
    expect(message().value).toBe("Thanks!");
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(a.save).toHaveBeenCalledWith({
        confirmEmailMessage: "Thanks!",
        reminderEmailMessage: "See you soon!",
      }),
    );
  });

  it("an emptied box goes back to our wording, and shows it", async () => {
    open({ confirmEmailMessage: "Thanks!" });
    fireEvent.change(message(), { target: { value: "   " } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(a.save).toHaveBeenCalledWith({ confirmEmailMessage: null }));
    await waitFor(() => expect(message().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.message));
  });

  it("turning the price off is saved", async () => {
    open();
    fireEvent.click(price());
    fireEvent.click(saveButton());
    // 🔴 Nothing else: this page may have been open since before someone wrote
    // the wording on their phone, and sending its old copy would delete it.
    await waitFor(() => expect(a.save).toHaveBeenCalledWith({ emailShowPrice: false }));
  });

  it("🔴 no signal: the save throws, and they can try again", async () => {
    a.save.mockRejectedValueOnce(new Error("Failed to fetch"));
    open();
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Couldn't save\. Check/)).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    expect(await screen.findByText("Saved. Emails sent from now on use this.")).toBeTruthy();
  });

  it("🔴 what they type while it saves is kept, and still needs saving", async () => {
    let finish!: (r: { ok: boolean }) => void;
    a.save.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    open();
    fireEvent.change(message(), { target: { value: "  Thanks!  " } });
    fireEvent.click(saveButton());
    tab("Reminder");
    fireEvent.change(message(), { target: { value: "See you soon!" } });
    finish({ ok: true });
    await waitFor(() => expect(saveButton().textContent).toBe("Save emails"));
    expect(message().value).toBe("See you soon!");
    // Not "Saved": there is newer wording on screen that isn't.
    expect(screen.queryByText("Saved. Emails sent from now on use this.")).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(a.save).toHaveBeenLastCalledWith({ reminderEmailMessage: "See you soon!" }));
    tab("Confirmation");
    expect(message().value).toBe("Thanks!");
  });

  it("🔴 a failed save says so and keeps what they typed", async () => {
    a.save.mockResolvedValue({ ok: false });
    open();
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Couldn't save\. Check/)).toBeTruthy();
    expect(message().value).toBe("Thanks!");
    expect(saveButton().disabled).toBe(false);
  });
});

describe("a shop whose calendar is in Acuity or Square", () => {
  it("🔴 is offered the reminder only: we send none of its confirmations", async () => {
    render(<ClientEmailsCard initial={NOTHING} toast={vi.fn()} calendar="elsewhere" />);
    expect(screen.queryByRole("button", { name: "Confirmation" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/The booking confirmation comes from Acuity or Square/)).toBeTruthy();
    expect(subject().value).toBe(DEFAULT_CLIENT_EMAILS.reminder.subject);
    fireEvent.change(message(), { target: { value: "See you soon!" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(a.save).toHaveBeenCalledWith({ reminderEmailMessage: "See you soon!" }));
  });

  it("booking here with one synced in as well: both emails, and what the synced ones get", () => {
    render(<ClientEmailsCard initial={NOTHING} toast={vi.fn()} calendar="both" />);
    expect(screen.getByRole("button", { name: "Confirmation" })).toBeTruthy();
    expect(screen.getByText(/Bookings made in Acuity or Square get your reminder message/)).toBeTruthy();
  });

  it("no synced calendar: not mentioned", () => {
    open();
    expect(screen.queryByText(/Acuity/)).toBeNull();
  });
});

describe("leaving with something unsaved", () => {
  it("🔴 the page can ask first: a draft is reported, and only while there is one", async () => {
    const unsavedRef: { current: (() => { dirty: boolean; saving: boolean }) | null } = { current: null };
    const view = render(<ClientEmailsCard initial={NOTHING} toast={vi.fn()} unsavedRef={unsavedRef} />);
    expect(unsavedRef.current?.()).toEqual({ dirty: false, saving: false });
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    expect(unsavedRef.current?.().dirty).toBe(true);
    fireEvent.click(saveButton());
    await waitFor(() => expect(unsavedRef.current?.()).toEqual({ dirty: false, saving: false }));
    view.unmount();
    expect(unsavedRef.current).toBeNull();
  });

  it("🔴 a tap on a link elsewhere asks, and staying keeps the draft", () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    open();
    const link = document.body.appendChild(Object.assign(document.createElement("a"), { href: "/dashboard/clients" }));
    // Stands in for the page change: it only runs if the tap gets through.
    const went = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener("click", went);
    fireEvent.click(link);
    expect(ask).not.toHaveBeenCalled();
    expect(went).toHaveBeenCalledTimes(1);
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    fireEvent.click(link);
    expect(ask).toHaveBeenCalledWith("You have unsaved email changes. Leave and lose them?");
    expect(went).toHaveBeenCalledTimes(1);
    expect(message().value).toBe("Thanks!");
    link.remove();
    ask.mockRestore();
  });
});

describe("the words we fill in", () => {
  it("🔴 a first tap, before touching a box, goes at the END of the message", () => {
    open();
    tab("Day");
    expect(message().value).toBe(`${DEFAULT_CLIENT_EMAILS.confirmation.message} {day}`);
  });

  it("🔴 a tap adds one where the caret was, in the box they were in", () => {
    open({ confirmEmailSubject: "Hi , see you soon" });
    fireEvent.focus(subject());
    subject().setSelectionRange(3, 3);
    tab("First name");
    expect(subject().value).toBe("Hi {firstName}, see you soon");
    expect(message().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.message);
  });

  it("🔴 after switching emails, a tap goes to the end of THAT message, never glued on", () => {
    open();
    fireEvent.focus(subject());
    tab("Reminder");
    tab("Day");
    expect(subject().value).toBe(DEFAULT_CLIENT_EMAILS.reminder.subject);
    expect(message().value).toBe(`${DEFAULT_CLIENT_EMAILS.reminder.message} {day}`);
    fireEvent.focus(message());
    fireEvent.click(screen.getByText("Go back to the standard wording"));
    tab("Time");
    expect(message().value).toBe(`${DEFAULT_CLIENT_EMAILS.reminder.message} {time}`);
  });

  it("🔴 one we can't fill in is named, and can't be saved", () => {
    open();
    fireEvent.change(message(), { target: { value: "Hi {name}" } });
    expect(screen.getByRole("alert").textContent).toContain("{name}");
    expect(saveButton().disabled).toBe(true);
  });

  it("🔴 a bad one in the OTHER email is explained from here too", () => {
    open();
    fireEvent.change(message(), { target: { value: "Hi {name}" } });
    tab("Reminder");
    expect(screen.getByRole("alert").textContent).toMatch(/confirmation email has \{name\}/);
    expect(saveButton().disabled).toBe(true);
  });

  it("Go back to the standard wording shows only when there is something to undo", () => {
    open();
    expect(screen.queryByText("Go back to the standard wording")).toBeNull();
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    fireEvent.click(screen.getByText("Go back to the standard wording"));
    expect(message().value).toBe(DEFAULT_CLIENT_EMAILS.confirmation.message);
    expect(saveButton().disabled).toBe(true);
  });
});

describe("the preview", () => {
  it("asks for nothing until it is opened, then shows the real email with what they typed", async () => {
    open();
    fireEvent.change(message(), { target: { value: "Thanks!" } });
    expect(a.preview).not.toHaveBeenCalled();
    tab("Preview");
    const frame = (await screen.findByTitle("Email preview", {}, { timeout: 3000 })) as HTMLIFrameElement;
    expect(a.preview).toHaveBeenLastCalledWith({
      kind: "confirmation",
      subject: null,
      message: "Thanks!",
      showPrice: true,
    });
    expect(frame.getAttribute("srcdoc")).toBe("<p>hello</p>");
    // 🔴 Nothing in an email may run in the dashboard.
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
  });

  it("🔴 no signal: the call throws, and it still says so", async () => {
    a.preview.mockRejectedValue(new Error("Failed to fetch"));
    open();
    tab("Preview");
    expect(await screen.findByText(/Couldn't load the preview/, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("a failure says so", async () => {
    a.preview.mockResolvedValue(null);
    open();
    tab("Preview");
    expect(await screen.findByText(/Couldn't load the preview/, {}, { timeout: 3000 })).toBeTruthy();
  });
});
