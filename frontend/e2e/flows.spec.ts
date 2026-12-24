import { expect, request, test } from "@playwright/test";
import { API_URL, BASE_URL } from "./env";
import { signIn } from "./session";

test.beforeEach(async () => {
  const api = await request.newContext();
  await api.post(`${API_URL}/__reset`);
  await api.dispose();
});

async function seed(body: object) {
  const api = await request.newContext();
  const res = await api.post(`${API_URL}/__seed`, { data: body });
  const row = await res.json();
  await api.dispose();
  return row as { reservationId: string; unitId: string };
}

test("public catalogue renders signed out", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  // Role queries skip hidden nodes, e.g. streamed HTML React has not swapped in yet.
  await expect(page.getByRole("heading", { name: "Dell Latitude 7440" }).getByRole("link")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reserve" })).toHaveCount(0);
});

test("student reserves and sees due date and next steps", async ({ page, context }) => {
  await signIn(context, "student");
  await page.goto("/devices/dell-latitude-7440");
  await expect(page.getByText("2 / 2 available").filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByRole("status")).toContainText(/Due back .*collect it at the Resource Center desk/);
  await expect(page.getByText("1 / 2 available").filter({ visible: true })).toBeVisible();
  await page.getByRole("link", { name: "View my reservations" }).click();
  await expect(page.getByRole("heading", { name: "My reservations" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "RESERVED" })).toBeVisible();
});

test("last-unit 409 suggests subscribe, then subscribe confirms", async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  await signIn(a, "student");
  await signIn(b, "student2");
  const pa = await a.newPage();
  const pb = await b.newPage();
  await pa.goto(`${BASE_URL}/devices/ipad-air-m2`);
  await pb.goto(`${BASE_URL}/devices/ipad-air-m2`);
  await pa.getByRole("button", { name: "Reserve" }).click();
  await expect(pa.getByRole("status")).toContainText("Reserved iPad Air M2");

  await pb.getByRole("button", { name: "Reserve" }).click();
  await expect(pb.getByRole("main").getByRole("alert")).toContainText(/No units left.*subscribe.*\(ref /);
  await pb.getByRole("button", { name: "Notify me when available" }).click();
  await expect(pb.getByRole("status")).toContainText("You will be emailed when iPad Air M2 is available");
  await a.close();
  await b.close();
});

test("staff collects and returns with confirm, timestamps and refresh", async ({ page, context }) => {
  await seed({ modelId: "dell-latitude-7440", sub: "auth0|student-1", email: "student1@campus.test" });
  await signIn(context, "staff");
  await page.goto("/staff");
  await page.getByRole("combobox", { name: "Status" }).selectOption("RESERVED");
  await page.getByRole("button", { name: "Mark collected" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Mark collected" }).click();
  await page.getByRole("button", { name: "Confirm collect" }).click();
  await expect(page.getByRole("status")).toContainText(/Collected dell-latitude-7440-u1 at .* Confirmation email queued/);
  await expect(page.getByText("No reservations.").filter({ visible: true })).toBeVisible();

  await page.getByRole("combobox", { name: "Status" }).selectOption("COLLECTED");
  await page.getByRole("searchbox", { name: "Find reservation" }).fill("student1");
  await page.getByRole("button", { name: "Mark returned" }).click();
  await page.getByRole("button", { name: "Confirm return" }).click();
  await expect(page.getByRole("status")).toContainText(/Returned dell-latitude-7440-u1 at .*subscribers will be notified/);
  await page.getByRole("combobox", { name: "Status" }).selectOption("RETURNED");
  await expect(page.getByRole("cell", { name: "RETURNED" })).toBeVisible();
});

test("overdue loans are highlighted", async ({ page, context }) => {
  await seed({ modelId: "dell-latitude-7440", sub: "auth0|student-1", email: "student1@campus.test", status: "COLLECTED", reservedHoursAgo: 72 });
  await signIn(context, "student");
  await page.goto("/reservations");
  await expect(page.getByText("Overdue").filter({ visible: true })).toBeVisible();
});

test("overdue loan blocks future dates when no other unit is available, while sibling units stay bookable", async ({ page, context }) => {
  await seed({ modelId: "ipad-air-m2", sub: "auth0|student-1", email: "student1@campus.test", status: "COLLECTED", reservedHoursAgo: 72 });
  await seed({ modelId: "dell-latitude-7440", sub: "auth0|student-1", email: "student1@campus.test", status: "COLLECTED", reservedHoursAgo: 72 });
  const futureIso = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const [fy, fm, fd] = futureIso.split("-").map(Number);
  const dayLabel = new Date(Date.UTC(fy, fm - 1, fd)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  await signIn(context, "student");
  await page.goto("/devices/ipad-air-m2");
  const ipadDayBtn = page.getByRole("button", { name: `Select ${dayLabel}`, exact: true });
  if ((await ipadDayBtn.count()) === 0) {
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await ipadDayBtn.first().click();
  await expect(page.getByTestId("cal-availability-status")).toContainText("No stock available");
  await expect(page.getByRole("button", { name: "Reserve" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Notify me when available" })).toBeVisible();

  const res = await page.request.post("/api/loan/reservations", {
    headers: { origin: BASE_URL },
    data: { modelId: "ipad-air-m2", loanDurationDays: 1, startDate: futureIso },
  });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe("NoAvailableUnits");

  await page.goto("/devices/dell-latitude-7440");
  const dellDayBtn = page.getByRole("button", { name: `Select ${dayLabel}`, exact: true });
  if ((await dellDayBtn.count()) === 0) {
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await dellDayBtn.first().click();
  await expect(page.getByTestId("cal-availability-status")).toContainText("Available for");
  await expect(page.getByTestId("cal-availability-status")).toContainText("(1 unit free)");
});

test("student gets 403 on /staff and on a forced collect call", async ({ page, context }) => {
  const row = await seed({ modelId: "dell-latitude-7440", sub: "auth0|student-1", email: "student1@campus.test" });
  await signIn(context, "student");
  await page.goto("/staff");
  await expect(page.getByRole("heading", { name: "403 — staff only" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Staff Admin" })).toHaveCount(0);

  const res = await page.request.post(`/api/loan/reservations/${row.reservationId}/collect`, { headers: { origin: BASE_URL } });
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toBe("ForbiddenRole");
  expect(res.headers()["x-correlation-id"]).toBeTruthy();
});

test("loan bag reserves several devices and reports each result", async ({ page, context }) => {
  await signIn(context, "student");
  await page.goto("/");
  await page.getByRole("article").filter({ hasText: "Dell Latitude 7440" }).getByRole("button", { name: "Add to loan bag" }).click();
  await page.getByRole("article").filter({ hasText: "iPad Air M2" }).getByRole("button", { name: "Add to loan bag" }).click();
  await page.getByRole("link", { name: "Loan bag, 2 items" }).click();
  await expect(page.getByRole("heading", { name: "Checkout & Reservation Review" })).toBeVisible();
  const submit = page.getByRole("button", { name: "Reserve all (2)" });
  await expect(submit).toBeDisabled();
  for (const box of await page.getByRole("checkbox").all()) await box.check();
  await submit.click();
  const done = page.getByRole("region", { name: "Done" });
  await expect(done).toContainText(/Reserved Dell Latitude 7440 \(unit .*\)\. Due back/);
  await expect(done).toContainText(/Reserved iPad Air M2/);
  await expect(page.getByRole("link", { name: "Loan bag, 0 items" })).toBeVisible();
  await page.getByRole("link", { name: "My Loans", exact: true }).click();
  await expect(page.getByRole("cell", { name: "RESERVED" })).toHaveCount(2);
});

test("staff admin shows dashboard tree navigation and dedicated live inventory", async ({ page, context }) => {
  await seed({ modelId: "dell-latitude-7440", sub: "auth0|student-1", email: "student1@campus.test" });
  await signIn(context, "staff");
  await page.goto("/staff");
  await expect(page).toHaveURL(/\/staff\/dashboard$/);
  await expect(page.getByRole("region", { name: "Desk summary" })).toContainText("Awaiting collection");
  await expect(page.getByRole("heading", { name: "Collection queue" })).toBeVisible();

  const side = page.getByRole("complementary", { name: "Staff sections" });
  await expect(side.getByRole("link", { name: /Collection queue/ })).toBeVisible();
  await expect(side.getByRole("link", { name: "Loans" })).toBeVisible();
  await expect(side.getByRole("link", { name: /Overdue/ })).toBeVisible();

  await side.getByRole("button", { name: /Collapse dashboard sections/i }).click();
  await expect(side.getByRole("link", { name: "Loans" })).toBeHidden();
  await side.getByRole("button", { name: /Expand dashboard sections/i }).click();
  await expect(side.getByRole("link", { name: "Loans" })).toBeVisible();

  await side.getByRole("link", { name: /Inventory/ }).click();
  await expect(page).toHaveURL(/\/staff\/inventory$/);
  await expect(page.getByRole("table", { name: "Equipment inventory" })).toContainText("Canon EOS R50");
});

test("staff inventory adds equipment with mandatory fields, toggles maintenance and removes items", async ({ page, context }) => {
  await signIn(context, "staff");
  await page.goto("/staff/inventory");

  await page.getByRole("button", { name: "Add equipment" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();

  // Submitting before completing mandatory fields stays open and shows an alert
  await dialog.getByRole("button", { name: "Save equipment" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Complete all mandatory fields");

  await dialog.getByLabel(/Equipment name/i).fill("Sony FX3 Kit");
  await dialog.getByLabel(/Category/i).fill("Camera");
  await dialog.getByLabel(/Description/i).fill("Full-frame cinema camera.");
  await dialog.getByLabel(/Image URL or \/catalogue\/ path/i).click();
  await dialog.getByRole("textbox", { name: /^Image URL/i }).fill("/catalogue/canon-eos-r50.webp");
  await dialog.getByLabel(/Label 1/i).fill("Sensor");
  await dialog.getByLabel(/Value 1/i).fill("Full-frame");

  await dialog.getByRole("button", { name: "Save equipment" }).click();
  await expect(page.getByRole("status")).toContainText("Added Sony FX3 Kit");

  const table = page.getByRole("table", { name: "Equipment inventory" });
  await expect(table).toContainText("Sony FX3 Kit");

  await page.getByRole("button", { name: "Move to maintenance" }).click();
  await expect(page.getByRole("status")).toContainText(/Moved campus-sony-fx3-kit-001 .* to maintenance/);

  await page.getByRole("button", { name: "Set available" }).click();
  await expect(page.getByRole("status")).toContainText(/Returned campus-sony-fx3-kit-001 .* to available/);

  await page.getByLabel(/New unit serial number/i).fill("FX3-EXTRA-002");
  await page.getByRole("button", { name: "Add unit" }).click();
  await expect(page.getByRole("status")).toContainText("FX3-EXTRA-002");

  const addedRow = page.locator("li", { hasText: "FX3-EXTRA-002" });
  await addedRow.getByRole("button", { name: "Remove" }).click();
  await addedRow.getByRole("button", { name: "Confirm remove" }).click();
  await expect(page.getByRole("status")).toContainText(/Removed unit/);

  const modelRow = page.locator("tr", { hasText: "Sony FX3 Kit" });
  await modelRow.getByRole("button", { name: "Remove model" }).click();
  await modelRow.getByRole("button", { name: "Confirm remove" }).click();
  await expect(page.getByRole("status")).toContainText("Removed Sony FX3 Kit");
});

test("staff users page renders above the fold, manages roles, and shows upstream errors", async ({ page, context }) => {
  await signIn(context, "staff");
  let failNext = false;
  let users = [
    {
      userId: "auth0|staff-1",
      email: "staff@campus.test",
      name: "Campus Staff",
      roles: ["staff"],
      createdAt: "2026-11-01T10:00:00Z",
      lastLogin: "2026-12-24T10:00:00Z",
      loginsCount: 8,
    },
    {
      userId: "google-oauth2|student-1",
      email: "afonso.caboz@gmail.com",
      name: "Afonso Caboz",
      roles: ["student"],
      createdAt: "2026-12-11T14:04:00Z",
      lastLogin: "2026-12-24T10:04:00Z",
      loginsCount: 3,
    },
  ];

  await page.route("**/api/staff/users", async (route) => {
    if (failNext) {
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          error: "AuthUnavailable",
          message: "Auth0 Management API request failed (HTTP 400: invalid_query_string).",
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ users, currentUserSub: "auth0|staff-1" }),
    });
  });

  await page.route("**/api/staff/users/*/roles", async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      users = users.map((u) => (u.userId === "google-oauth2|student-1" ? { ...u, roles: ["staff", "student"] } : u));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, assigned: true }),
      });
      return;
    }
    if (method === "DELETE") {
      users = users.map((u) => (u.userId === "google-oauth2|student-1" ? { ...u, roles: ["student"] } : u));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, assigned: false }),
      });
      return;
    }
    await route.abort();
  });

  await page.goto("/staff/users");
  const table = page.getByRole("table", { name: "Registered users" });
  await expect(table).toContainText("Afonso Caboz");

  const side = page.getByRole("complementary", { name: "Staff sections" });
  await expect(side.getByRole("link", { name: /Users/ })).toContainText("2");

  const listStyle = await page.locator("nav.crumbs ol").evaluate((el) => getComputedStyle(el).listStyleType);
  expect(listStyle).toBe("none");

  const viewport = page.viewportSize()!;
  const headBox = (await page.locator(".page-head").boundingBox())!;
  expect(headBox.height).toBeLessThan(300);

  for (const loc of [
    page.getByRole("button", { name: "Refresh" }),
    page.getByLabel("Find user"),
    table,
  ]) {
    const box = (await loc.boundingBox())!;
    expect(box.y + 20).toBeLessThan(viewport.height);
  }

  const rows = table.locator("tbody tr");
  expect(await rows.count()).toBe(2);
  for (let i = 0; i < 2; i += 1) {
    const rowBox = (await rows.nth(i).boundingBox())!;
    expect(rowBox.height).toBeLessThan(140);
  }

  await page.getByRole("button", { name: "Assign Staff" }).click();
  await expect(page.getByRole("status")).toContainText("Assigned Staff role to afonso.caboz@gmail.com");
  await expect(page.getByRole("button", { name: "Remove Staff" })).toBeVisible();

  await page.getByRole("button", { name: "Remove Staff" }).click();
  await expect(page.getByRole("status")).toContainText("Removed Staff role from afonso.caboz@gmail.com");
  await expect(page.getByRole("button", { name: "Assign Staff" })).toBeVisible();

  failNext = true;
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator('.alert[role="alert"]')).toContainText("Auth0 Management API request failed (HTTP 400: invalid_query_string).");
});

test("cross-origin POST is rejected by the proxy", async ({ page, context }) => {
  await signIn(context, "staff");
  await page.goto("/");
  const res = await page.request.post("/api/loan/reservations", { headers: { origin: "https://evil.example" }, data: { loanDurationDays: 1, modelId: "dell-latitude-7440" } });
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toBe("CrossOriginRejected");
});

test("signed-out proxy call returns 401 and pages prompt sign-in", async ({ page }) => {
  const res = await page.request.post("/api/loan/reservations", { headers: { origin: BASE_URL }, data: { loanDurationDays: 1, modelId: "dell-latitude-7440" } });
  expect(res.status()).toBe(401);
  await page.goto("/reservations");
  await expect(page.getByRole("link", { name: "Sign in" }).last()).toHaveAttribute("href", "/auth/login?returnTo=%2Freservations");
});

test("identity in the request body is ignored; the token decides", async ({ page, context }) => {
  await signIn(context, "student");
  await page.goto("/");
  const res = await page.request.post("/api/loan/reservations", {
    headers: { origin: BASE_URL },
    data: { loanDurationDays: 1, modelId: "ipad-air-m2", studentEmail: "attacker@evil.example", roles: ["staff"] },
  });
  expect(res.status()).toBe(201);
  const rows = await (await page.request.get("/api/loan/reservations")).json();
  expect(rows[0].studentEmail).toBe("student1@campus.test");
});

test("chosen loan period controls the calendar and the recorded due date", async ({ page, context }) => {
  await signIn(context, "student");
  await page.goto("/devices/dell-latitude-7440");
  await expect(page.getByRole("heading", { name: "Device facts" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Loan details" })).toBeVisible();
  const period = page.getByRole("combobox", { name: "Loan period for Dell Latitude 7440" });
  await expect(period).toHaveValue("1");
  const initialWindow = await page.locator(".cal-summary").filter({ visible: true }).textContent();
  await period.selectOption("2");
  await expect(page.locator(".cal-summary").filter({ visible: true })).not.toHaveText(initialWindow!);
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByRole("status")).toContainText("Reserved Dell Latitude 7440");
  const response = await page.request.get("/api/loan/reservations");
  const rows = await response.json();
  expect(Date.parse(rows[0].dueAt) - Date.parse(rows[0].reservedAt)).toBe(2 * 86400000);
});

test("future date and period are preserved through both the loan bag and direct reserve", async ({ page, context }) => {
  const targetStart = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
  const targetDue = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const [sy, sm, sd] = targetStart.split("-").map(Number);
  const [dy, dm, dd] = targetDue.split("-").map(Number);
  const fmtShort = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const fmtFull = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const startLabel = fmtShort(sy, sm, sd);
  const startFull = fmtFull(sy, sm, sd);
  const dueFull = fmtFull(dy, dm, dd);

  await signIn(context, "student");

  // 1. Add to loan bag after choosing a future date (+4 days) and 2-day loan period
  await page.goto("/devices/dell-latitude-7440");
  await page.getByRole("combobox", { name: "Loan period for Dell Latitude 7440" }).selectOption("2");
  const bagDayBtn = page.getByRole("button", { name: `Select ${startLabel}`, exact: true });
  if ((await bagDayBtn.count()) === 0) {
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await bagDayBtn.first().click();
  await expect(page.getByTestId("cal-availability-status")).toContainText(`Available for ${startLabel}`);
  await page.getByRole("button", { name: "Add to loan bag" }).click();

  await page.getByRole("link", { name: "Loan bag, 1 item" }).click();
  await expect(page).toHaveURL(/\/bag$/);
  await expect(page.getByLabel("Start date for Dell Latitude 7440")).toHaveValue(targetStart);
  await expect(page.getByRole("combobox", { name: "Loan period for Dell Latitude 7440" })).toHaveValue("2");
  await expect(page.getByText(`Loan window: ${startFull} – ${dueFull}`)).toBeVisible();

  for (const box of await page.getByRole("checkbox").all()) await box.check();
  await page.getByRole("button", { name: "Reserve all (1)" }).click();
  const done = page.getByRole("region", { name: "Done" });
  await expect(done).toContainText(`Loan starts ${startFull}. Due back ${dueFull}.`);

  // 2. Direct Reserve on a second device with future date (+4 days) and 2-day period
  await page.goto("/devices/ipad-air-m2");
  await page.getByRole("combobox", { name: "Loan period for iPad Air M2" }).selectOption("2");
  const directDayBtn = page.getByRole("button", { name: `Select ${startLabel}`, exact: true });
  if ((await directDayBtn.count()) === 0) {
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await directDayBtn.first().click();
  await expect(page.getByTestId("cal-availability-status")).toContainText(`Available for ${startLabel}`);
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByRole("status")).toContainText(`Loan starts ${startFull}. Due back ${dueFull}.`);

  // 3. Verify persisted reservations and /reservations table show exact scheduled dates
  const rows = await (await page.request.get("/api/loan/reservations")).json();
  expect(rows).toHaveLength(2);
  for (const r of rows) {
    expect(r.startAt).toBe(`${targetStart}T00:00:00.000Z`);
    expect(r.dueAt).toBe(`${targetDue}T00:00:00.000Z`);
  }
  await page.goto("/reservations");
  await expect(page.getByRole("cell", { name: startFull })).toHaveCount(2);
  await expect(page.getByRole("cell", { name: dueFull })).toHaveCount(2);
});

test("catalogue images, collapsible filters and loan controls fit a phone screen", async ({ page, context }) => {
  await signIn(context, "student");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("img", { name: "Dell Latitude 7440" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Loan period for Dell Latitude 7440" })).toHaveValue("1");

  const filterToggle = page.getByRole("button", { name: /Filters/ });
  const filterSearch = page.getByRole("searchbox", { name: "Search" });
  await expect(filterToggle).toHaveAttribute("aria-expanded", "false");
  await expect(filterSearch).toBeHidden();
  await filterToggle.click();
  await expect(filterToggle).toHaveAttribute("aria-expanded", "true");
  await expect(filterSearch).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await filterToggle.click();
  await expect(filterToggle).toHaveAttribute("aria-expanded", "false");
  await expect(filterSearch).toBeHidden();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto("/devices/dell-latitude-7440");
  await expect(page.getByRole("heading", { name: "Loan details" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/rc-detail-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("searchbox", { name: "Search" })).toBeVisible();
  await page.screenshot({ path: "/tmp/rc-catalogue-desktop.png", fullPage: true });
});

test("navbar theme toggle runs a smooth view transition and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Dark mode" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await page.evaluate(() => {
    const w = window as Window & { __vtCalls?: number };
    w.__vtCalls = 0;
    const orig = document.startViewTransition.bind(document);
    document.startViewTransition = (cb) => {
      w.__vtCalls = (w.__vtCalls ?? 0) + 1;
      return orig(cb);
    };
  });

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  expect(await page.evaluate(() => (window as Window & { __vtCalls?: number }).__vtCalls)).toBe(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.themeTransition)).toBeUndefined();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
  expect(await page.evaluate(() => (window as Window & { __vtCalls?: number }).__vtCalls)).toBe(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.themeTransition)).toBeUndefined();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => (window as Window & { __vtCalls?: number }).__vtCalls)).toBe(2);
});

test("anonymous visitor accepts cookie and data privacy policy and reviews /privacy", async ({ browser }) => {
  const anonContext = await browser.newContext();
  const page = await anonContext.newPage();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE_URL}/`);
  const banner = page.getByRole("complementary", { name: "Cookie & data privacy" });
  await expect(banner).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.setViewportSize({ width: 1280, height: 800 });
  await banner.getByRole("link", { name: "Read policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { name: "Cookie & Data Privacy Policy" })).toBeVisible();
  const storageTable = page.getByRole("table", { name: "Cookies and browser storage used by Campus Device Hub" });
  await expect(storageTable).toContainText("__session");
  await expect(storageTable).toContainText("theme");
  await expect(storageTable).toContainText("loan-bag:v1");
  await expect(page.getByRole("heading", { name: "Personal data for registered accounts" })).toBeVisible();

  await page.getByRole("button", { name: "Accept policy" }).click();
  await expect(banner).toBeHidden();
  await expect(page.getByText("Accepted", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("complementary", { name: "Cookie & data privacy" })).toHaveCount(0);
  await page.goto(`${BASE_URL}/`);
  await expect(page.getByRole("complementary", { name: "Cookie & data privacy" })).toHaveCount(0);
  await anonContext.close();

  const signedInContext = await browser.newContext();
  await signIn(signedInContext, "student");
  const signedInPage = await signedInContext.newPage();
  await signedInPage.goto(`${BASE_URL}/`);
  await expect(signedInPage.getByRole("complementary", { name: "Cookie & data privacy" })).toHaveCount(0);
  await signedInContext.close();
});

test("register shows data policy before redirecting to Auth0 sign-up", async ({ page }) => {
  const authUrls: string[] = [];
  await page.route("**/auth/login*", async (route) => {
    authUrls.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body>Auth0 stub</body></html>" });
  });

  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Register" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Data privacy policy before registering" })).toBeVisible();
  const modalSubmit = dialog.getByRole("button", { name: "Accept & continue to registration" });
  await expect(modalSubmit).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(modalSubmit).toBeEnabled();
  await Promise.all([
    page.waitForURL(/\/auth\/login\?screen_hint=signup$/),
    modalSubmit.click(),
  ]);
  expect(authUrls[0]).toBe(`${BASE_URL}/auth/login?screen_hint=signup`);

  await page.goto("/register?returnTo=%2Freservations");
  await expect(page.getByRole("heading", { name: "Data privacy policy before registering" })).toBeVisible();
  const pageSubmit = page.getByRole("button", { name: "Accept & continue to registration" });
  await expect(pageSubmit).toBeDisabled();
  await page.getByRole("checkbox").check();
  await expect(pageSubmit).toBeEnabled();
  await Promise.all([
    page.waitForURL(/\/auth\/login\?screen_hint=signup&returnTo=%2Freservations$/),
    pageSubmit.click(),
  ]);
  expect(authUrls[1]).toBe(`${BASE_URL}/auth/login?screen_hint=signup&returnTo=%2Freservations`);
});

test("new user who registers via Auth0 login switch must accept data policy after registration", async ({ browser }) => {
  const ctx = await browser.newContext();
  await signIn(ctx, "student", { policyAccepted: false });
  const page = await ctx.newPage();

  await page.goto(`${BASE_URL}/`);
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Accept the data privacy policy to continue" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Sign out" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Accept the data privacy policy or sign out to close this dialog."),
  ).toBeVisible();

  const blocked = await page.request.post(`${BASE_URL}/api/loan/reservations`, {
    headers: { origin: BASE_URL },
    data: { modelId: "dell-latitude-7440", loanDurationDays: 1 },
  });
  expect(blocked.status()).toBe(403);
  expect((await blocked.json()).error).toBe("DataPolicyNotAccepted");

  const acceptBtn = dialog.getByRole("button", { name: "Accept & continue" });
  await expect(acceptBtn).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(acceptBtn).toBeEnabled();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/privacy/accept") && r.status() === 200),
    acceptBtn.click(),
  ]);
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  const allowed = await page.request.post(`${BASE_URL}/api/loan/reservations`, {
    headers: { origin: BASE_URL },
    data: { modelId: "dell-latitude-7440", loanDurationDays: 1 },
  });
  expect(allowed.status()).toBe(201);
  await ctx.close();
});

test("user who accepts via Register modal is not prompted again after Auth0 sign-up", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  await page.route("**/auth/login*", async (route) => {
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body>Auth0 stub</body></html>" });
  });

  await page.goto(`${BASE_URL}/`);
  await page.getByRole("banner").getByRole("button", { name: "Register" }).click();
  const modal = page.locator("dialog[open]");
  await modal.getByRole("checkbox").check();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/privacy/pre-register") && r.status() === 200),
    page.waitForURL(/\/auth\/login\?screen_hint=signup$/),
    modal.getByRole("button", { name: "Accept & continue to registration" }).click(),
  ]);

  await signIn(ctx, "student", { policyAccepted: false });
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/privacy/accept") && r.status() === 200),
    page.goto(`${BASE_URL}/`),
  ]);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await page.reload();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await page.goto(`${BASE_URL}/devices/dell-latitude-7440`);
  const allowed = await page.request.post(`${BASE_URL}/api/loan/reservations`, {
    headers: { origin: BASE_URL },
    data: { modelId: "dell-latitude-7440", loanDurationDays: 1 },
  });
  expect(allowed.status()).toBe(201);
  await ctx.close();
});
