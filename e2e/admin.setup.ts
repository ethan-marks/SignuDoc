import { expect, test } from "@playwright/test";

import { e2eSetupToken } from "../playwright.config";
import {
  E2E_PASSWORD,
  ORGANIZATION_NAME,
  supportEmail,
  watchForContentSecurityPolicyViolations,
} from "./support/admin-session";

test("the first visitor sets the site up", async ({
  context: adminContext,
  page: adminPage,
}) => {
  const runId = String(Date.now());
  const adminEmail = `admin+${runId}@example.com`;
  const outsiderEmail = `outsider+${runId}@elsewhere.example`;
  const cspViolations: string[] = [];
  watchForContentSecurityPolicyViolations(adminPage, cspViolations);

  await adminPage.goto("/setup");
  if (new URL(adminPage.url()).pathname === "/login") {
    throw new Error(
      "The site is already set up. Check that global setup wiped the E2E database before running this project.",
    );
  }

  // Until someone has set it up, every front door leads to the setup page
  // and nobody can create an ordinary account.
  for (const frontDoor of ["/", "/login", "/signup"]) {
    await adminPage.goto(frontDoor);
    await expect(adminPage).toHaveURL(/\/setup$/);
  }

  const earlySignup = await adminContext.request.post(
    "/api/auth/sign-up/email",
    {
      data: {
        email: outsiderEmail,
        name: "Olive Outsider",
        password: E2E_PASSWORD,
      },
      headers: { origin: new URL(adminPage.url()).origin },
    },
  );

  expect(earlySignup.status()).toBe(403);
  expect(await earlySignup.json()).toMatchObject({ code: "setup_required" });

  await adminPage.getByLabel("Organization name").fill(ORGANIZATION_NAME);
  await adminPage.getByLabel("Your name").fill("Ada Admin");
  await adminPage.getByLabel("Your email").fill(adminEmail);
  await adminPage.getByLabel("Password").fill(E2E_PASSWORD);

  // Setup does not finish without an address people can write to for
  // help. Nothing stands in for it, the administrator's own included.
  await adminPage.getByLabel("Setup token").fill(e2eSetupToken);
  await adminPage.getByRole("button", { name: "Finish setup" }).click();
  await expect(
    adminPage.getByText("Enter an email address people can write to for help"),
  ).toBeVisible();
  await expect(adminPage).toHaveURL(/\/setup$/);
  await adminPage.getByLabel("Support email").fill(supportEmail);

  // The deployment sets SETUP_TOKEN, so knowing the URL is not enough.
  await adminPage.getByLabel("Setup token").fill("not the token");
  await adminPage.getByRole("button", { name: "Finish setup" }).click();
  await expect(
    adminPage.getByText("This is not the setup token for this site"),
  ).toBeVisible();

  await adminPage.getByLabel("Setup token").fill(e2eSetupToken);
  await adminPage.getByRole("button", { name: "Finish setup" }).click();

  // Setup ends signed in, on the administrator's settings.
  await expect(adminPage).toHaveURL(/\/settings#organization$/);
  await expect(
    adminPage.getByRole("link", { exact: true, name: ORGANIZATION_NAME }),
  ).toBeVisible();
  await expect(adminPage.getByLabel("Organization name")).toHaveValue(
    ORGANIZATION_NAME,
  );
  await expect(adminPage.getByLabel("Support address")).toHaveValue(
    supportEmail,
  );
  // The starting sign-up rule is the administrator's own email domain.
  await expect(adminPage.getByLabel("Email domains")).toHaveValue(
    "example.com",
  );
  await expect(
    adminPage.getByText("Emails are being captured, not sent"),
  ).toBeVisible();

  expect(cspViolations).toEqual([]);
});
