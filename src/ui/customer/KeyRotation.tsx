"use client";

import { useEffect, useState } from "react";
import { Button } from "../Button";
import { CopyButton } from "../CopyButton";
import { ConfirmDialog, Dialog } from "../Dialog";
import { Panel, SectionTitle } from "../Panel";
import { Note, SettingRow } from "../SettingRow";

const KEY_REJECTED_MESSAGE =
  "This key no longer works. It may have been rotated in another tab or turned off. Enter your current key. If you don't have it, ask whoever gave you the key for a new one.";

export function customerFetch(path: string, key: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${key}`);
  return fetch(path, {
    ...init,
    cache: "no-store",
    credentials: "omit",
    headers,
  });
}

function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function formatRetryWait(seconds: number | null): string {
  if (seconds == null) return "a moment";
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

async function isKeyRefused(key: string): Promise<boolean> {
  try {
    const res = await customerFetch("/api/customer/usage", key);
    return res.status === 401;
  } catch {
    return false;
  }
}

type RotateState =
  | { kind: "idle" }
  | { kind: "confirm" }
  | { kind: "rotating" }
  | { kind: "reveal"; newKey: string; rotatedAt: string }
  | { kind: "rotated"; at: string }
  | { kind: "limited"; wait: string; until: number | null }
  | { kind: "failed" };

function RevealKeyDialog({ newKey, onDone }: { newKey: string; onDone: () => void }) {
  return (
    <Dialog
      open
      onClose={onDone}
      dismissible={false}
      title="Your new key"
      description="Copy it now. It's shown only this once and can't be shown again."
      footer={
        <Button variant="primary" icon="check" onClick={onDone}>
          I&apos;ve saved it
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-1 rounded-lg bg-bg-alt px-3 py-1.5 font-mono text-[12px]">
          <span className="min-w-0 flex-1 break-all">{newKey}</span>
          <CopyButton value={newKey} label="Copy new key" />
        </div>
        <Note tone="warning">
          Your old key has stopped working. Replace it in every tool that uses it.
        </Note>
      </div>
    </Dialog>
  );
}

export function KeySection({
  currentKey,
  formatTime,
  onRotated,
  onKeyRejected,
}: {
  currentKey: string;
  formatTime: (iso: string) => string;
  onRotated: (nextKey: string) => void;
  onKeyRejected: (message: string) => void;
}) {
  const [state, setState] = useState<RotateState>({ kind: "idle" });
  const limitedUntil = state.kind === "limited" ? state.until : null;

  useEffect(() => {
    if (limitedUntil == null) return;
    const delay = Math.max(0, limitedUntil - Date.now());
    const timer = setTimeout(() => {
      setState((prev) => (prev.kind === "limited" ? { kind: "idle" } : prev));
    }, delay);
    return () => clearTimeout(timer);
  }, [limitedUntil]);

  const handleFailure = async () => {
    if (await isKeyRefused(currentKey)) {
      onKeyRejected(KEY_REJECTED_MESSAGE);
      return;
    }
    setState({ kind: "failed" });
  };

  const rotate = async () => {
    setState({ kind: "rotating" });
    try {
      const res = await customerFetch("/api/customer/rotate", currentKey, { method: "POST" });
      if (res.status === 401) {
        onKeyRejected(KEY_REJECTED_MESSAGE);
        return;
      }
      if (res.status === 429) {
        const seconds = parseRetryAfterSeconds(res.headers.get("Retry-After"));
        setState({
          kind: "limited",
          wait: formatRetryWait(seconds),
          until: seconds != null ? Date.now() + seconds * 1000 : null,
        });
        return;
      }
      if (!res.ok) {
        await handleFailure();
        return;
      }
      const data = await res.json().catch(() => null);
      if (typeof data?.key !== "string" || !data.key) {
        await handleFailure();
        return;
      }
      onRotated(data.key);
      setState({
        kind: "reveal",
        newKey: data.key,
        rotatedAt: formatTime(new Date().toISOString()),
      });
    } catch {
      await handleFailure();
    }
  };

  return (
    <section className="mt-8 space-y-3">
      <SectionTitle icon="key" title="Your key" />
      <Panel className="px-5">
        <SettingRow
          title="Rotate key"
          hint="Get a new key and turn this one off at once. Do this if the key may have leaked."
        >
          <Button
            variant="secondary"
            icon="autorenew"
            disabled={limitedUntil != null}
            onClick={() => setState({ kind: "confirm" })}
          >
            Rotate key
          </Button>
        </SettingRow>
        {state.kind === "rotated" && (
          <div className="pb-4">
            <Note tone="success">
              Rotated at {state.at}. This tab now uses the new key; the old one no longer works.
            </Note>
          </div>
        )}
        {state.kind === "limited" && (
          <div className="pb-4">
            <Note tone="danger">
              Too many attempts. Try again in {state.wait}. Your current key still works.
            </Note>
          </div>
        )}
        {state.kind === "failed" && (
          <div className="pb-4">
            <Note tone="danger">
              Couldn&apos;t rotate the key. Nothing changed: your current key still works. Try
              again.
            </Note>
          </div>
        )}
      </Panel>
      <ConfirmDialog
        open={state.kind === "confirm" || state.kind === "rotating"}
        onClose={() => setState({ kind: "idle" })}
        onConfirm={() => void rotate()}
        variant="danger"
        title="Rotate this key?"
        message="Your current key stops working the moment you confirm. You get a new key, shown only once: put it in every tool that used the old one. Your usage and budget carry over."
        confirmText="Rotate key"
        confirmIcon="autorenew"
        loading={state.kind === "rotating"}
      />
      {state.kind === "reveal" && (
        <RevealKeyDialog
          newKey={state.newKey}
          onDone={() => setState({ kind: "rotated", at: state.rotatedAt })}
        />
      )}
    </section>
  );
}
