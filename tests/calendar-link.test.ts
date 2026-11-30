import { describe, expect, it } from "vitest";
import { bookingWhen, calendarDates, calendarUrl } from "@/lib/calendar-link";
import type { WaitingItem } from "@/lib/types";

// Monday 23 November 2026, 11:00 in London
const received = "2026-11-23T11:00:00Z";

describe("reading when a booking is for", () => {
  it("reads a weekday and time as the next one after the email arrived", () => {
    expect(bookingWhen("Your table for 6 on Thursday at 7:30pm is confirmed.", received)).toEqual({ y: 2026, m: 11, d: 26, hour: 19, minute: 30 });
    // Sent on a Monday, "Monday" means next week
    expect(bookingWhen("See you Monday at 1pm", received)).toEqual({ y: 2026, m: 11, d: 30, hour: 13, minute: 0 });
  });

  it("reads written dates, with or without a year, and 24-hour times", () => {
    expect(bookingWhen("Your reservation for Saturday 5th December at 19:45", received)).toEqual({ y: 2026, m: 12, d: 5, hour: 19, minute: 45 });
    expect(bookingWhen("Booking confirmed for December 12", received)).toEqual({ y: 2026, m: 12, d: 12 });
    expect(bookingWhen("Table booked: 14/12 at 8.15pm", received)).toEqual({ y: 2026, m: 12, d: 14, hour: 20, minute: 15 });
    expect(bookingWhen("Your table on 3/1/2027 at 12:30", received)).toEqual({ y: 2027, m: 1, d: 3, hour: 12, minute: 30 });
  });

  it("rolls a date that has already passed this year into next year", () => {
    expect(bookingWhen("Your stay on 10 January", received)).toEqual({ y: 2027, m: 1, d: 10 });
  });

  it("reads a hotel stay as all-day, ignoring the check-in time", () => {
    expect(bookingWhen("Two rooms, 14 to 16 December. Check-in from 3pm.", received)).toEqual({ y: 2026, m: 12, d: 14, until: { y: 2026, m: 12, d: 16 } });
    expect(bookingWhen("Your stay: 30th–2nd Jan", received)).toBeUndefined(); // across months: not guessed
  });

  it("reads tonight and tomorrow", () => {
    expect(bookingWhen("Your table tonight at 8pm", received)).toEqual({ y: 2026, m: 11, d: 23, hour: 20, minute: 0 });
    expect(bookingWhen("See you tomorrow at 12:30", received)).toEqual({ y: 2026, m: 11, d: 24, hour: 12, minute: 30 });
  });

  it("gives up rather than guess when there's no date", () => {
    expect(bookingWhen("Secure your table now. Booking reference CR-48213.", received)).toBeUndefined();
    expect(bookingWhen("Your booking is on 31 November", received)).toBeUndefined();
  });
});

describe("calendar dates", () => {
  it("makes a 2-hour event in London time, crossing midnight if needed", () => {
    expect(calendarDates({ y: 2026, m: 11, d: 26, hour: 19, minute: 30 })).toBe("20261126T193000/20261126T213000");
    expect(calendarDates({ y: 2026, m: 12, d: 31, hour: 23, minute: 0 })).toBe("20261231T230000/20270101T010000");
  });

  it("makes all-day events with Google's exclusive end date", () => {
    expect(calendarDates({ y: 2026, m: 12, d: 12 })).toBe("20261212/20261213");
    expect(calendarDates({ y: 2026, m: 12, d: 14, until: { y: 2026, m: 12, d: 16 } })).toBe("20261214/20261217");
  });
});

describe("the Add to calendar link", () => {
  const booking: WaitingItem = {
    id: "b1",
    channel: "gmail",
    url: "https://mail.google.com/mail/#all/b1",
    from: { name: "The Copper Room", email: "reservations@thecopperroom.co.uk" },
    subject: "Your reservation is confirmed",
    snippet: "Your table for 6 on Thursday at 7:30pm is confirmed. Booking reference CR-48213.",
    lastMessageAt: received,
    messageCount: 1,
    knownContact: false,
    isDirect: true,
  };

  it("fills in the title, time, place and the email", () => {
    const url = new URL(calendarUrl(booking, "lewis@hitlist.app"));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    const p = url.searchParams;
    expect(p.get("action")).toBe("TEMPLATE");
    expect(p.get("text")).toBe("Table for 6 at The Copper Room");
    expect(p.get("dates")).toBe("20261126T193000/20261126T213000");
    expect(p.get("ctz")).toBe("Europe/London");
    expect(p.get("location")).toBe("The Copper Room");
    expect(p.get("details")).toContain("CR-48213");
    expect(p.get("details")).toContain("https://mail.google.com/mail/#all/b1");
    expect(p.get("authuser")).toBe("lewis@hitlist.app");
  });

  it("still opens a filled-in event without dates when the email has none", () => {
    const p = new URL(calendarUrl({ ...booking, snippet: "Secure your table now." })).searchParams;
    expect(p.get("dates")).toBeNull();
    expect(p.get("text")).toBe("The Copper Room");
    expect(p.get("authuser")).toBeNull();
  });
});
