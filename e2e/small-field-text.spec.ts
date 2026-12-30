import {
  type Browser,
  devices,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";
import { extractLink, waitForEmail } from "./support/outbox";
import { writeSamplePdf } from "./support/sample-pdf";

const SIGNER_EMAIL = "sam.small@example.com";

async function dragBy(page: Page, handle: Locator, dx: number, dy: number) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test("a small date box still shows its label and its date", async ({
  browser,
  page,
}, testInfo) => {
  await test.step("the sender shrinks a date box and still sees its label", async () => {
    await signInAsAdministrator(page);
    await page.goto("/envelopes/new");
    await page.getByLabel("Envelope title").fill("Small date box");
    await page
      .getByLabel("Upload PDF")
      .setInputFiles(await writeSamplePdf(testInfo.outputPath("small.pdf")));
    await page.getByRole("button", { name: "Next ->" }).click();
    await page.getByLabel("Signer 1 name").fill("Sam Small");
    await page.getByLabel("Signer 1 email").fill(SIGNER_EMAIL);
    await page.getByRole("button", { name: "Next →" }).click();
    await expect(page).toHaveURL(/\/prepare$/);

    await page.getByRole("button", { exact: true, name: "Signature" }).click();

    const target = page.getByLabel("Place Signature on page 1");
    const box = (await target.boundingBox())!;

    await target.click({
      position: { x: box.width * 0.4, y: box.height * 0.3 },
    });
    await expect(page.getByRole("status")).toHaveText("Saved");
    await page
      .getByRole("button", { exact: true, name: "Date" })
      .first()
      .click();
    await page
      .getByLabel("Place Date on page 1")
      .click({ position: { x: box.width * 0.4, y: box.height * 0.4 } });
    await expect(page.getByRole("status")).toHaveText("Saved");

    const dateField = page.getByRole("button", { name: "Sam Small · Date" });
    const before = (await dateField.boundingBox())!;

    // Shorter and narrower than the size below which the label used to hide.
    await dragBy(
      page,
      page.getByRole("button", { name: "Resize Date field from bottom-right" }),
      -before.width * 0.4,
      -before.height * 0.4,
    );
    await expect(page.getByRole("status")).toHaveText("Saved");
    await expect(dateField.getByText("Date", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Next →" }).click();
    await page.getByRole("button", { name: "Send envelope" }).click();

    const confirmation = page.getByRole("dialog", {
      name: "Send this envelope?",
    });

    await confirmation.getByRole("checkbox").check();
    await confirmation.getByRole("button", { name: "Send now" }).click();
    await expect(page).toHaveURL(/\/envelopes\/[^/]+$/);
  });

  await test.step("the signer sees the whole date in the small box", async () => {
    const invitation = await waitForEmail({
      template: "signing_invitation",
      to: SIGNER_EMAIL,
    });
    const signerContext = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });
    const signerPage = await signerContext.newPage();

    await signerPage.goto(extractLink(invitation.text, "/sign/"));

    const consent = signerPage.getByRole("dialog", { name: "Before you sign" });

    await consent
      .getByRole("checkbox", {
        name: "I agree to use electronic records and signatures",
      })
      .check();
    await consent.getByRole("button", { name: "Agree and continue" }).click();

    const date = signerPage
      .locator("[data-signing-field] p")
      .filter({ hasText: /^[A-Z][a-z]+ \d{1,2}, \d{4}$/ });

    await expect(date).toBeVisible();

    // Not cut off: the text fits inside its box.
    const fits = await date.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    );

    expect(fits).toBe(true);
    await signerContext.close();
  });
});

/** Opens a signer's invitation and agrees to sign electronically. */
async function openInvitation(browser: Browser, email: string, mobile = false) {
  const invitation = await waitForEmail({
    template: "signing_invitation",
    to: email,
  });
  const context = await browser.newContext(
    mobile
      ? {
          ...devices[
            browser.browserType().name() === "webkit" ? "iPhone 13" : "Pixel 5"
          ],
          viewport: { height: 800, width: 360 },
        }
      : { viewport: { height: 900, width: 1440 } },
  );
  const signerPage = await context.newPage();

  await signerPage.goto(extractLink(invitation.text, "/sign/"));

  const consent = signerPage.getByRole("dialog", { name: "Before you sign" });

  await consent
    .getByRole("checkbox", {
      name: "I agree to use electronic records and signatures",
    })
    .check();
  await consent.getByRole("button", { name: "Agree and continue" }).click();
  await expect(consent).toBeHidden();

  return { context, signerPage };
}

async function sendSmallAnswers(page: Page, email: string, pdfPath: string) {
  await signInAsAdministrator(page);
  await page.goto("/envelopes/new");
  await page.getByLabel("Envelope title").fill("Small answers");
  await page
    .getByLabel("Upload PDF")
    .setInputFiles(await writeSamplePdf(pdfPath));
  await page.getByRole("button", { name: "Next ->" }).click();
  await page.getByLabel("Signer 1 name").fill("Sam Small");
  await page.getByLabel("Signer 1 email").fill(email);
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page).toHaveURL(/\/prepare$/);

  const place = async (tool: string, y: number) => {
    await page.getByRole("button", { exact: true, name: tool }).first().click();
    const target = page.getByLabel(`Place ${tool} on page 1`);
    const box = (await target.boundingBox())!;
    await target.click({ position: { x: box.width * 0.4, y: box.height * y } });
    await expect(page.getByRole("status")).toHaveText("Saved");
  };

  await place("Signature", 0.2);
  await place("Text", 0.35);
  const textBox = (await page
    .getByRole("button", { name: "Sam Small · Text" })
    .boundingBox())!;
  await dragBy(
    page,
    page.getByRole("button", { name: "Resize Text field from bottom-right" }),
    0,
    -textBox.height * 0.55,
  );
  await expect(page.getByRole("status")).toHaveText("Saved");
  await place("Number", 0.5);
  await place("Date", 0.75);
  await place("Name", 0.85);
  await place("Dropdown", 0.65);
  await page.getByRole("textbox", { name: "Choices" }).fill("Monthly\nYearly");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Send envelope" }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Send this envelope?",
  });
  await confirmation.getByRole("checkbox").check();
  await confirmation.getByRole("button", { name: "Send now" }).click();
  await expect(page).toHaveURL(/\/envelopes\/[^/]+$/);
}

test("mobile signing keeps small answers visible during and after editing", async ({
  browser,
  browserName,
  baseURL,
}, testInfo) => {
  const email = `small-${browserName}-${testInfo.retry}-${Date.now()}@example.com`;

  // Mouse resizing needs a desktop pointer as well as a wide viewport.
  const sender = await browser.newContext({
    ...devices[browserName === "webkit" ? "Desktop Safari" : "Desktop Chrome"],
    baseURL,
    viewport: { height: 900, width: 1440 },
  });
  try {
    await sendSmallAnswers(
      await sender.newPage(),
      email,
      testInfo.outputPath("answers.pdf"),
    );
  } finally {
    await sender.close();
  }

  const { context, signerPage } = await openInvitation(browser, email, true);
  const stamps = signerPage.locator("[data-signing-field] p");
  await expect(stamps.filter({ hasText: "Sam Small" })).toBeVisible();
  await expect(
    stamps.filter({ hasText: /^[A-Z][a-z]+ \d{1,2}, \d{4}$/ }),
  ).toBeVisible();

  for (const [label, value] of [
    ["Enter text", "42 Maple"],
    ["Enter a number", "12.5"],
    ["Choose one", "Yearly"],
  ]) {
    const trigger = signerPage.getByRole("button", {
      name: new RegExp(`^${label}`),
    });
    await expect(trigger).toBeVisible();
    await trigger.tap();
    const dialog = signerPage.getByRole("dialog", { name: label });
    const control = dialog.getByLabel(label, { exact: true });
    await expect(control).toBeFocused();
    await expect(control).toHaveCSS("font-size", "16px");
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (label === "Choose one") {
      await control.selectOption(value);
    } else {
      if (label === "Enter a number") {
        await expect(control).toHaveAttribute("inputmode", "decimal");
        await control.fill("12,5");
        await expect(control).toHaveAttribute("aria-invalid", "true");
        await expect(control).toHaveAccessibleDescription(
          "Enter a number, such as 1250 or 12.5.",
        );
        // Closed again, the small field still tells a screen reader why.
        await dialog.getByRole("button", { name: "Done" }).tap();
        await expect(trigger).toHaveAccessibleDescription(
          "Enter a number, such as 1250 or 12.5.",
        );
        await trigger.tap();
        await expect(control).toBeFocused();
      }
      await control.fill(value);
    }
    await expect(control).toHaveValue(value);
    await expect(control).toBeVisible();
    await expect(control).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
    await dialog.getByRole("button", { name: "Done" }).tap();
    await expect(trigger).toBeFocused();
    const answer = trigger.getByText(value, { exact: true });
    await expect(answer).toBeVisible();
    await expect
      .poll(() =>
        answer.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth + 1 &&
            element.scrollHeight <= element.clientHeight + 1,
        ),
      )
      .toBe(true);
  }

  await test.step("edit a small field while the document is zoomed in", async () => {
    await signerPage.getByRole("button", { name: "Zoom in" }).tap();
    await expect(signerPage.getByText("110%", { exact: true })).toBeVisible();
    const trigger = signerPage.getByRole("button", { name: /^Enter text/ });
    await expect(trigger).toBeVisible();
    await trigger.tap();
    const dialog = signerPage.getByRole("dialog", { name: "Enter text" });
    const input = dialog.getByRole("textbox");
    await input.tap();
    await input.fill("Oak St");
    await input.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(trigger.getByText("Oak St", { exact: true })).toBeVisible();
    await trigger.tap();
    await expect(input).toHaveValue("Oak St");
    await dialog.getByRole("button", { name: "Done" }).tap();
  });
  const signingUrl = signerPage.url();
  await context.close();

  if (browserName === "chromium") {
    await test.step("inline editing survives a change to a narrow viewport", async () => {
      const desktop = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      await desktop.goto(signingUrl);
      const number = desktop.getByRole("textbox", { name: "Enter a number" });
      const field = desktop
        .locator("[data-signing-field]")
        .filter({ has: number });
      await expect(field.locator(".field-fit-text")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      await expect(field).toHaveCSS("border-top-width", "2px");
      await number.fill("12,5");
      await expect(number).toHaveCSS("font-size", "14px");
      await expect(number).toHaveCSS("padding-left", "8px");
      await expect(number).toHaveAccessibleDescription(
        "Enter a number, such as 1250 or 12.5.",
      );
      await desktop.setViewportSize({ width: 360, height: 800 });
      await expect(
        desktop.getByRole("button", { name: /^Enter text/ }),
      ).toBeVisible();
      await expect(number).toBeFocused();
      await expect(number).toHaveCSS("font-size", "16px");
      await number.fill("12.5");
      await number.blur();
      const trigger = desktop.getByRole("button", {
        name: "Enter a number: 12.5",
      });
      await trigger.click();
      const dialog = desktop.getByRole("dialog", { name: "Enter a number" });
      const input = dialog.getByRole("textbox");
      await expect(input).toBeFocused();
      await desktop.setViewportSize({ width: 1440, height: 900 });
      await expect(dialog).toBeVisible();
      await expect(input).toBeFocused();
      await input.press("Enter");
      await expect(dialog).toBeHidden();
      await expect(number).toBeFocused();
      await expect(number).toHaveValue("12.5");
      await desktop.close();
    });
  }
});

// Chinese and Japanese characters are about twice as wide as Latin ones.
const LONG_JAPANESE_NAME = "長谷川左衛門太郎右衛門之助介之丞山田花子";

test("a long Japanese name fits its box, and a later signer sees an earlier typed signature centred", async ({
  browser,
  page,
}, testInfo) => {
  const second = { email: "sora.second@example.com", name: "Sora Second" };
  const firstEmail = "hanako.first@example.com";

  await test.step("the sender places a name and a signature for each signer", async () => {
    await signInAsAdministrator(page);
    await page.goto("/envelopes/new");
    await page.getByLabel("Envelope title").fill("Wide name");
    await page
      .getByLabel("Upload PDF")
      .setInputFiles(await writeSamplePdf(testInfo.outputPath("wide.pdf")));
    await page.getByRole("button", { name: "Next ->" }).click();
    await page.getByLabel("Signer 1 name").fill(LONG_JAPANESE_NAME);
    await page.getByLabel("Signer 1 email").fill(firstEmail);
    await page.getByRole("button", { name: "+ Add another signer" }).click();
    await page.getByLabel("Signer 2 name").fill(second.name);
    await page.getByLabel("Signer 2 email").fill(second.email);
    await page.getByRole("button", { name: "Next →" }).click();
    await expect(page).toHaveURL(/\/prepare$/);

    const place = async (tool: string, signer: string, y: number) => {
      await page
        .getByRole("button", {
          name: new RegExp(`${signer} \\d+ fields? placed`),
        })
        .click();
      await page
        .getByRole("button", { exact: true, name: tool })
        .first()
        .click();

      const target = page.getByLabel(`Place ${tool} on page 1`);
      const box = (await target.boundingBox())!;

      await target.click({
        position: { x: box.width * 0.4, y: box.height * y },
      });
      await expect(page.getByRole("status")).toHaveText("Saved");
    };

    await place("Signature", LONG_JAPANESE_NAME, 0.2);
    await place("Name", LONG_JAPANESE_NAME, 0.3);
    await place("Signature", second.name, 0.5);
    await page.getByRole("button", { name: "Next →" }).click();
    await page.getByRole("button", { name: "Send envelope" }).click();

    const confirmation = page.getByRole("dialog", {
      name: "Send this envelope?",
    });

    await confirmation.getByRole("checkbox").check();
    await confirmation.getByRole("button", { name: "Send now" }).click();
    await expect(page).toHaveURL(/\/envelopes\/[^/]+$/);
  });

  await test.step("the first signer sees their whole name, then signs", async () => {
    const { context, signerPage } = await openInvitation(browser, firstEmail);
    const name = signerPage
      .locator("[data-signing-field] p")
      .filter({ hasText: LONG_JAPANESE_NAME });

    await expect(name).toBeVisible();
    await expect
      .poll(() =>
        name.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      )
      .toBe(true);

    await signerPage
      .getByRole("button", { exact: true, name: "Signature" })
      .click();
    const dialog = signerPage.getByRole("dialog", {
      name: "Add your signature",
    });

    // Short, so its box has room on both sides.
    await dialog.getByLabel("Type signature").fill("Hanako");
    await dialog.getByRole("button", { name: "Apply signature" }).click();
    await signerPage.getByRole("button", { name: "Finish" }).click();
    await signerPage
      .getByRole("dialog", { name: "Finish signing?" })
      .getByRole("button", { name: "Finish signing" })
      .click();
    await expect(signerPage).toHaveURL(/\/sign\/[^/]+\/done/);
    await context.close();
  });

  await test.step("the second signer sees the first typed signature centred", async () => {
    const { context, signerPage } = await openInvitation(browser, second.email);
    // The first signer's typed signature, locked, in the cursive font.
    const signature = signerPage
      .locator('[data-signing-field] p[style*="Snell Roundhand"]')
      .filter({ hasText: "Hanako" });

    await expect(signature).toBeVisible();

    const offset = await signature.evaluate((element) => {
      const box = element
        .closest("[data-signing-field]")!
        .getBoundingClientRect();
      const range = document.createRange();

      range.selectNodeContents(element);

      const text = range.getBoundingClientRect();

      return Math.abs(text.left + text.width / 2 - (box.left + box.width / 2));
    });

    expect(offset).toBeLessThan(3);
    await context.close();
  });
});
