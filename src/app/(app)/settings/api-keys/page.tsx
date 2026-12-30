import { redirect } from "next/navigation";

import { ApiKeysPanel } from "@/components/settings/fork-api-keys-panel";
import { listApiKeys, type ApiKeyRecord } from "@/lib/api/keys";
import { isAdminUser } from "@/lib/auth/admin";
import { getAuthSession } from "@/lib/auth/server";
import { isMissingSchemaError } from "@/lib/settings";

// Administrators only. The layout already sends a signed-out visitor to
// the login page; this page sends anyone else back to their own settings.
export default async function ApiKeysPage() {
  const session = await getAuthSession();

  if (!session || !(await isAdminUser(session.user.id))) {
    redirect("/settings");
  }

  let initialKeys: ApiKeyRecord[] | null = null;
  let loadError: string | null = null;

  try {
    initialKeys = await listApiKeys();
  } catch (error) {
    loadError = isMissingSchemaError(error)
      ? "API keys are not available until the database migration has been applied."
      : "API keys could not be loaded.";
  }

  return <ApiKeysPanel initialKeys={initialKeys} loadError={loadError} />;
}
