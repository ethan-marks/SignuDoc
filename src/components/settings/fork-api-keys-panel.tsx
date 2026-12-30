"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";

import { FieldShell, ShellButton } from "@/components/shared/form-shell";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// API keys, for an administrator. The full key is shown once, here, after
// it is generated. The server stores a hash and the prefix and last four
// characters, which is all the list below can show.

const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";
const LABEL_MAX_LENGTH = 80;

type ApiKeyRow = {
  createdAt: number;
  id: string;
  keyLast4: string;
  keyPrefix: string;
  lastUsedAt: number | null;
  name: string;
  ownerEmail: string;
  ownerName: string;
  revokedAt: number | null;
};

type CreatedKey = {
  createdAt: number;
  id: string;
  key: string;
  keyLast4: string;
  keyPrefix: string;
  name: string;
};

type ApiKeysPanelProps = {
  initialKeys: ApiKeyRow[] | null;
  loadError?: string | null;
};

function keyHint(keyPrefix: string, keyLast4: string): string {
  return `${keyPrefix}…${keyLast4}`;
}

function formatWhen(seconds: number): string {
  return new Date(seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

export function ApiKeysPanel({
  initialKeys,
  loadError = null,
}: ApiKeysPanelProps) {
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(initialKeys);
  const [label, setLabel] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(loadError);
  const [isGenerating, setIsGenerating] = useState(false);
  const [revealed, setRevealed] = useState<CreatedKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<ApiKeyRow | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const secretInput = useRef<HTMLInputElement>(null);

  async function reloadKeys(): Promise<boolean> {
    const response = await fetch("/api/admin/legacy-api-keys");
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
      keys?: ApiKeyRow[];
    } | null;

    if (!response.ok || !payload?.keys) {
      setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
      return false;
    }

    setKeys(payload.keys);
    setError(null);
    return true;
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isGenerating) {
      return;
    }

    const trimmed = label.trim();

    if (trimmed.length > LABEL_MAX_LENGTH) {
      setLabelError(
        `Use a label of ${String(LABEL_MAX_LENGTH)} characters or fewer.`,
      );
      return;
    }

    setIsGenerating(true);
    setLabelError(null);
    setError(null);
    setCopied(false);

    try {
      const response = await fetch("/api/admin/legacy-api-keys", {
        body: JSON.stringify({ name: trimmed }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as {
        created?: CreatedKey;
        error?: string;
      } | null;

      if (!response.ok || !payload?.created?.key) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return;
      }

      // Shown once. A failed reload must not hide it.
      setRevealed(payload.created);
      setLabel("");

      try {
        await reloadKeys();
      } catch {
        setError(
          "The key was created, but the list could not be reloaded. Copy the key above before you leave this page.",
        );
      }
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
    } finally {
      setIsGenerating(false);
    }
  }

  async function copySecret() {
    if (!revealed) {
      return;
    }

    try {
      await navigator.clipboard.writeText(revealed.key);
      setCopied(true);
    } catch {
      secretInput.current?.select();
      setCopied(false);
      setError("Select the key and copy it. The browser blocked the copy.");
    }
  }

  async function confirmRevoke() {
    if (!pendingRevoke || isRevoking) {
      return;
    }

    setIsRevoking(true);
    setError(null);

    try {
      const response = await fetch(
        `/api/admin/legacy-api-keys/${encodeURIComponent(pendingRevoke.id)}/revoke`,
        { method: "POST" },
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!response.ok) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return;
      }

      setPendingRevoke(null);
      await reloadKeys();
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
    } finally {
      setIsRevoking(false);
    }
  }

  return (
    <section className="panel scroll-mt-6 p-6 sm:p-8" id="api-keys">
      <div className="space-y-8">
        <div className="space-y-2">
          <p className="section-eyebrow">Administrator</p>
          <h2 className="text-2xl font-extrabold tracking-[-0.03em] text-(--fg)">
            API keys
          </h2>
          <p className="max-w-2xl text-sm leading-6 text-(--secondary)">
            A key lets another system create and send signing requests. It is
            shown once, when you generate it. Requests sent with it are made as
            the administrator who generated it. Only administrators can create
            or revoke a key.
          </p>
          <Link
            className="inline-flex text-sm font-semibold text-(--accent-ink) underline decoration-[rgb(var(--accent-rgb)/0.35)] underline-offset-4"
            href="/settings#organization"
          >
            Back to organization settings
          </Link>
        </div>

        {error ? (
          <p className="notice notice-danger" role="alert">
            {error}
          </p>
        ) : null}

        <form className="space-y-4" noValidate onSubmit={handleGenerate}>
          <div className="max-w-md">
            <FieldShell
              disabled={isGenerating}
              error={labelError ?? undefined}
              helper="Optional. Shown in the list so you can tell keys apart."
              ignorePasswordManagers
              label="Label"
              maxLength={LABEL_MAX_LENGTH}
              name="api-key-label"
              onChange={(event) => {
                setLabel(event.target.value);
                setLabelError(null);
              }}
              placeholder="Contract system"
              readOnly={false}
              value={label}
            />
          </div>
          <ShellButton className="w-fit" loading={isGenerating} type="submit">
            {isGenerating ? "Generating..." : "Generate API key"}
          </ShellButton>
        </form>

        {revealed ? (
          <div className="space-y-3 rounded-2xl border border-(--danger) bg-(--danger-soft) p-4">
            <p className="text-sm font-bold text-(--fg)" role="alert">
              Copy this key now. It will not be shown again.
            </p>
            <p className="text-sm leading-6 text-(--secondary)">
              SignuDoc stores only a hash of the key. If you lose it, revoke it
              and generate a new one.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="New API key"
                className="field-input min-w-0 flex-1 font-mono text-sm"
                readOnly
                ref={secretInput}
                spellCheck={false}
                value={revealed.key}
              />
              <button
                className="btn-quiet shrink-0"
                onClick={() => void copySecret()}
                type="button"
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <button
              className="btn-quiet"
              onClick={() => {
                setRevealed(null);
                setCopied(false);
              }}
              type="button"
            >
              I have saved this key
            </button>
          </div>
        ) : null}

        <div className="space-y-3 border-t border-(--border) pt-8">
          <h3 className="text-lg font-extrabold tracking-[-0.02em] text-(--fg)">
            Keys
          </h3>
          {keys === null && !error ? (
            <p className="text-sm text-(--secondary)">Loading API keys...</p>
          ) : null}
          {keys && keys.length === 0 ? (
            <p className="text-sm text-(--secondary)">No API keys yet.</p>
          ) : null}
          {keys && keys.length > 0 ? (
            <ul aria-label="API keys" className="space-y-3">
              {keys.map((apiKey) => {
                const revoked = apiKey.revokedAt !== null;
                const hint = keyHint(apiKey.keyPrefix, apiKey.keyLast4);

                return (
                  <li
                    className="well flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                    key={apiKey.id}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <p className="truncate text-[0.9375rem] font-bold text-(--fg)">
                        {apiKey.name}
                      </p>
                      <p className="truncate font-mono text-sm text-(--secondary)">
                        {hint}
                      </p>
                      <p className="text-xs leading-5 text-(--tertiary)">
                        Created {formatWhen(apiKey.createdAt)}
                        {" · "}
                        {apiKey.lastUsedAt === null
                          ? "Not used yet"
                          : `Last used ${formatWhen(apiKey.lastUsedAt)}`}
                      </p>
                      <p className="truncate text-xs text-(--tertiary)">
                        Acts as {apiKey.ownerName} ({apiKey.ownerEmail})
                      </p>
                    </div>
                    {revoked ? (
                      <span className="pill pill-neutral shrink-0">
                        Revoked
                      </span>
                    ) : (
                      <button
                        aria-label={`Revoke ${apiKey.name}`}
                        className="btn-quiet btn-quiet-danger shrink-0"
                        disabled={isRevoking}
                        onClick={() => {
                          setError(null);
                          setPendingRevoke(apiKey);
                        }}
                        type="button"
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </div>

      {pendingRevoke ? (
        <Dialog
          onOpenChange={(open) => {
            if (!open && !isRevoking) {
              setPendingRevoke(null);
            }
          }}
          open
        >
          <DialogContent className="max-w-md sm:p-8" showCloseButton={false}>
            <div className="space-y-4">
              <DialogHeader className="space-y-3">
                <DialogTitle>Revoke this API key?</DialogTitle>
                <DialogDescription>
                  {pendingRevoke.name} (
                  {keyHint(pendingRevoke.keyPrefix, pendingRevoke.keyLast4)})
                  will stop working immediately. Anything still using it will be
                  refused. This cannot be undone.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
                <ShellButton
                  disabled={isRevoking}
                  onClick={() => setPendingRevoke(null)}
                  variant="secondary"
                >
                  Cancel
                </ShellButton>
                <ShellButton
                  loading={isRevoking}
                  onClick={() => void confirmRevoke()}
                  variant="danger"
                >
                  {isRevoking ? "Revoking..." : "Revoke key"}
                </ShellButton>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
