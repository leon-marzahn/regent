"use client";

import { AI_PROVIDERS } from "@/shared/constants/providers";
import { Field, Input, Tag } from "@/ui";

export const OPENDESIGN_CONTROL_KEY_FORM = "opendesign-control-key";
export const OPENDESIGN_CONTROL_KEY_LABEL = "Control Key";

export function usesOpenDesignControlKeyForm(provider: string | null | undefined): boolean {
  return Boolean(
    provider && AI_PROVIDERS?.[provider]?.credentialForm === OPENDESIGN_CONTROL_KEY_FORM,
  );
}

export function openDesignControlKeyUrl(provider: string | null | undefined): string | undefined {
  return provider ? AI_PROVIDERS?.[provider]?.notice?.apiKeyUrl : undefined;
}

export function buildOpenDesignSpecificData(
  controlKey: string,
): { opendesignControlKey: string } | undefined {
  const trimmed = controlKey.trim();
  return trimmed ? { opendesignControlKey: trimmed } : undefined;
}

export function OpenDesignControlKeyField({
  provider,
  value,
  onChange,
  configured = false,
  disabled = false,
}: {
  provider?: string | null;
  value: string;
  onChange: (value: string) => void;
  configured?: boolean;
  disabled?: boolean;
}) {
  const apiKeyUrl = openDesignControlKeyUrl(provider);
  const apiKeyUrlLabel = apiKeyUrl?.replace(/^https?:\/\//, "");

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-text">Quota tracking</p>
        {configured && <Tag tone="success">Configured</Tag>}
      </div>
      <p className="text-xs text-text-muted">
        Optional. OpenDesign Go quota tracking needs a{" "}
        <code className="font-mono">vela_ctrl_…</code> control-plane key{" "}
        {apiKeyUrl ? (
          <>
            from{" "}
            <a
              href={apiKeyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent-text underline"
            >
              {apiKeyUrlLabel}
            </a>
          </>
        ) : (
          "from your OpenDesign account settings"
        )}
        .
      </p>
      <Field
        label={OPENDESIGN_CONTROL_KEY_LABEL}
        hint={
          configured
            ? "Leave blank to keep the saved control key. Enter a new key to replace it."
            : undefined
        }
      >
        <Input
          mono
          type="password"
          name="opendesignControlKey"
          autoComplete="new-password"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder="vela_ctrl_..."
          className="max-md:text-base"
        />
      </Field>
    </div>
  );
}
