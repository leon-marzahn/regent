"use client";

import { useRef, useState } from "react";
import { Button, Field, FileButton, Input, Segmented, Switch, Tag } from "@/ui";
import { ConfirmDialog, Dialog } from "@/ui";
import LanguageSwitcherJs from "@/shared/components/LanguageSwitcher";
import { useTheme as useThemeJs } from "@/shared/hooks/useTheme";
import { APP_CONFIG } from "@/shared/constants/config";
import { STOP_APP, stopApp } from "@/ui/frame/stopApp";
import { logout } from "@/ui/frame/useFrameData";
import { useUpdate } from "@/ui/frame/useUpdate";
import { Note, SettingRow, SettingRowSkeleton, SettingsSection } from "@/ui";
import { notify, type SettingsApi } from "./useSettings";

const LanguageSwitcher = LanguageSwitcherJs as unknown as React.ComponentType<{
  hideTrigger?: boolean;
  isOpen?: boolean;
  onClose?: () => void;
}>;
const useTheme = useThemeJs as unknown as () => {
  theme: "light" | "dark" | "system";
  setTheme: (t: string) => void;
};

export function Appearance() {
  const { theme, setTheme } = useTheme();
  const [lang, setLang] = useState(false);
  return (
    <>
      <SettingsSection id="appearance" icon="palette" title="Appearance">
        <SettingRow title="Theme">
          <Segmented
            value={theme ?? "system"}
            onChange={setTheme}
            options={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              { value: "system", label: "System" },
            ]}
          />
        </SettingRow>
        <SettingRow
          title="Language"
          hint="Dashboard text only. Requests through the gateway aren't affected."
        >
          <Button size="sm" icon="translate" onClick={() => setLang(true)}>
            Change
          </Button>
        </SettingRow>
      </SettingsSection>
      {/* Outside the card: its (hidden) wrapper would get a divider line from divide-y. */}
      <LanguageSwitcher hideTrigger isOpen={lang} onClose={() => setLang(false)} />
    </>
  );
}

export function Routing({ api }: { api: SettingsApi }) {
  const s = api.settings;
  const accounts =
    s?.fallbackStrategy === "round-robin"
      ? "rr"
      : s?.fallbackStrategy === "cache-affinity"
        ? "affinity"
        : "fill";
  const combos =
    s?.comboStrategy === "round-robin"
      ? "rr"
      : s?.comboStrategy === "per-chat"
        ? "chat"
        : "fallback";
  return (
    <SettingsSection id="routing" icon="alt_route" title="Routing">
      {!s ? (
        <>
          <SettingRowSkeleton />
          <SettingRowSkeleton />
        </>
      ) : (
        <>
          <SettingRow
            title="Accounts of one provider"
            hint={
              accounts === "fill"
                ? "Use the first account until it runs out or fails, then the next."
                : accounts === "affinity"
                  ? "Keep each conversation on the same account so its prompt cache is reused. Conversations spread across accounts; if one fails, the next takes over."
                  : `Take turns: ${s.stickyRoundRobinLimit ?? 3} requests per account, then move on.`
            }
          >
            <Segmented
              value={accounts}
              onChange={(v) =>
                void api
                  .save({
                    fallbackStrategy:
                      v === "rr"
                        ? "round-robin"
                        : v === "affinity"
                          ? "cache-affinity"
                          : "fill-first",
                  })
                  .catch(() => {})
              }
              options={[
                { value: "fill", label: "Fill first" },
                { value: "rr", label: "Take turns" },
                { value: "affinity", label: "By chat" },
              ]}
            />
          </SettingRow>
          {accounts === "rr" && (
            <SettingRow
              title="Requests per turn"
              hint="Keeping a few in a row on one account helps prompt caching."
            >
              <NumberSave
                value={s.stickyRoundRobinLimit ?? 3}
                onSave={(n) => api.save({ stickyRoundRobinLimit: n })}
              />
            </SettingRow>
          )}
          <SettingRow
            title="Models in a combo"
            hint={
              combos === "fallback"
                ? "Default for combos without their own choice: try them in order and move on only when one fails."
                : combos === "chat"
                  ? "Default for combos without their own choice: each conversation sticks to one model so its cache stays warm. Each combo can override this on the Combos page."
                  : `Take turns between the models: ${s.comboStickyRoundRobinLimit ?? 1} request${(s.comboStickyRoundRobinLimit ?? 1) === 1 ? "" : "s"} each.`
            }
          >
            <Segmented
              value={combos}
              onChange={(v) =>
                void api
                  .save({
                    comboStrategy:
                      v === "rr" ? "round-robin" : v === "chat" ? "per-chat" : "fallback",
                  })
                  .catch(() => {})
              }
              options={[
                { value: "fallback", label: "In order" },
                { value: "rr", label: "Take turns" },
                { value: "chat", label: "Per chat" },
              ]}
            />
          </SettingRow>
          {combos === "rr" && (
            <SettingRow title="Requests per model">
              <NumberSave
                value={s.comboStickyRoundRobinLimit ?? 1}
                onSave={(n) => api.save({ comboStickyRoundRobinLimit: n })}
              />
            </SettingRow>
          )}
        </>
      )}
    </SettingsSection>
  );
}

function NumberSave({ value, onSave }: { value: number; onSave: (n: number) => Promise<unknown> }) {
  const [v, setV] = useState(String(value));
  const n = parseInt(v, 10);
  const dirty = n !== value;
  return (
    <span className="flex items-center gap-2">
      <Input
        type="number"
        min={1}
        value={v}
        onChange={(e) => setV(e.target.value)}
        className="w-20"
      />
      {dirty && (
        <Button size="sm" disabled={!(n >= 1)} onClick={() => void onSave(n).catch(() => {})}>
          Save
        </Button>
      )}
    </span>
  );
}

export function Network({ api }: { api: SettingsApi }) {
  const s = api.settings;
  const [url, setUrl] = useState<string | null>(null);
  const [skip, setSkip] = useState<string | null>(null);
  const [test, setTest] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const proxyUrl = url ?? s?.outboundProxyUrl ?? "";
  const noProxy = skip ?? s?.outboundNoProxy ?? "";

  const runTest = async () => {
    setBusy(true);
    setTest(null);
    try {
      const res = await fetch("/api/settings/proxy-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proxyUrl: proxyUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      setTest(
        res.ok && data.ok
          ? { tone: "success", text: `Works: answered ${data.status} in ${data.elapsedMs} ms` }
          : { tone: "danger", text: data.error || "The proxy didn't answer" },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection id="network" icon="lan" title="Network">
      {!s ? (
        <SettingRowSkeleton />
      ) : (
        <>
          <SettingRow
            title="Send provider traffic through a proxy"
            hint="For networks that block AI providers directly. Takes effect immediately."
          >
            <Switch
              checked={s.outboundProxyEnabled === true}
              onChange={(v) => void api.save({ outboundProxyEnabled: v }).catch(() => {})}
              label="Outbound proxy"
            />
          </SettingRow>
          {s.outboundProxyEnabled === true && (
            <SettingRow stack title="Proxy">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Proxy URL">
                  <Input
                    value={proxyUrl}
                    placeholder="http://127.0.0.1:7890"
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </Field>
                <Field label="Skip for" hint="Comma-separated hosts that go direct">
                  <Input
                    value={noProxy}
                    placeholder="localhost, 127.0.0.1"
                    onChange={(e) => setSkip(e.target.value)}
                  />
                </Field>
                <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                  <Button
                    size="sm"
                    icon="network_check"
                    loading={busy}
                    disabled={!proxyUrl.trim()}
                    onClick={() => void runTest()}
                  >
                    Test
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    icon="check"
                    onClick={() =>
                      void api
                        .save({
                          outboundProxyUrl: proxyUrl.trim(),
                          outboundNoProxy: noProxy.trim(),
                        })
                        .then(() => notify().success("Proxy saved"))
                        .catch(() => {})
                    }
                  >
                    Save
                  </Button>
                  {test && <Note tone={test.tone}>{test.text}</Note>}
                </div>
              </div>
            </SettingRow>
          )}
        </>
      )}
    </SettingsSection>
  );
}

const KEEP = [
  { value: "200", label: "200" },
  { value: "1000", label: "1,000" },
  { value: "5000", label: "5,000" },
];

export function RequestLogging({ api }: { api: SettingsApi }) {
  const s = api.settings;
  const envLocked = s?.requestLogsEnvOverride === true;
  const on = envLocked ? s?.enableRequestLogs === true : s?.enableObservability === true;
  const keep = String(s?.observabilityMaxRecords ?? 1000);
  return (
    <SettingsSection id="request-logging" icon="receipt_long" title="Request logging">
      {!s ? (
        <SettingRowSkeleton />
      ) : (
        <>
          <SettingRow
            title="Save request and response bodies"
            hint={
              <>
                Lets you open a request on the Usage page and see exactly what was sent and what
                came back. Off, you still get tokens, cost and timing for every request, just not
                the content.
              </>
            }
          >
            <Switch
              checked={on}
              disabled={envLocked}
              onChange={(v) => void api.save({ enableObservability: v }).catch(() => {})}
              label="Save request bodies"
            />
          </SettingRow>
          {envLocked && (
            <div className="py-3">
              <Note tone="warning">
                Set by <code className="font-mono">ENABLE_REQUEST_LOGS</code> when the app was
                started, so this switch can&rsquo;t change it. Remove the variable to control it
                here.
              </Note>
            </div>
          )}
          {on && (
            <>
              <SettingRow
                title="Keep the last"
                hint="Older requests are deleted as new ones come in."
              >
                <Segmented
                  value={KEEP.some((k) => k.value === keep) ? keep : "1000"}
                  onChange={(v) =>
                    void api.save({ observabilityMaxRecords: Number(v) }).catch(() => {})
                  }
                  options={KEEP}
                />
              </SettingRow>
              <SettingRow
                title="What's saved"
                hint="Prompts and replies can contain anything you or your tools sent, including secrets pasted into a chat. They stay on this machine."
              >
                <span className="flex flex-wrap gap-1 sm:justify-end">
                  <Tag>Prompt</Tag>
                  <Tag>Reply</Tag>
                  <Tag>Headers</Tag>
                </span>
              </SettingRow>
            </>
          )}
        </>
      )}
    </SettingsSection>
  );
}

type BackupKind = "archive" | "json";
type BackupAction = { kind: BackupKind; direction: "export" | "import" };

const BACKUP_SPECS: Record<
  BackupKind,
  {
    endpoint: string;
    accept: string;
    exportError: string;
    exportSuccess: string;
    importError: string;
    importSuccess: string;
    confirmMessage: (name: string) => string;
  }
> = {
  archive: {
    endpoint: "/api/settings/backup",
    accept: ".tar.gz,.tgz,application/gzip,application/x-gzip",
    exportError: "Couldn't create the backup",
    exportSuccess: "Backup downloaded",
    importError: "Couldn't restore the backup",
    importSuccess: "Backup restored",
    confirmMessage: (name) =>
      `Restoring ${name} replaces the database and credentials key here. Download a backup first if you might want them back.`,
  },
  json: {
    endpoint: "/api/settings/database",
    accept: ".json,application/json",
    exportError: "Couldn't create the portable export",
    exportSuccess: "Portable export downloaded",
    importError: "Couldn't restore the portable export",
    importSuccess: "Portable export restored",
    confirmMessage: (name) =>
      `Restoring ${name} replaces all providers, accounts, keys, combos and settings here. Download a backup first if you might want them back.`,
  },
};

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

function filenameFromDisposition(header: string | null) {
  const match = /filename="([^"]+)"/i.exec(header ?? "");
  return match?.[1] || "regent-backup.tar.gz";
}

export function Backup({ api }: { api: SettingsApi }) {
  const pending = useRef<File | null>(null);
  const [ask, setAsk] = useState<BackupAction | null>(null);
  const [password, setPassword] = useState("");
  const [busyAction, setBusyAction] = useState<BackupAction | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState<{ file: File; kind: BackupKind } | null>(
    null,
  );

  const run = async () => {
    const action = ask;
    const pw = password;
    if (!action) return;
    const spec = BACKUP_SPECS[action.kind];
    setAsk(null);
    setPassword("");
    setBusyAction(action);
    try {
      if (action.direction === "export") {
        const res = await fetch(spec.endpoint, { headers: { "x-9r-password": pw } });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || spec.exportError);
        }
        if (action.kind === "archive") {
          downloadBlob(
            await res.blob(),
            filenameFromDisposition(res.headers.get("content-disposition")),
          );
        } else {
          const data = await res.json().catch(() => ({}));
          downloadBlob(
            new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
            `regent-export-${new Date().toISOString().replace(/[.:]/g, "-")}.json`,
          );
        }
        notify().success(spec.exportSuccess);
      } else if (pending.current) {
        let init: RequestInit;
        if (action.kind === "archive") {
          const form = new FormData();
          form.append("file", pending.current);
          form.append("password", pw);
          init = { method: "POST", body: form };
        } else {
          let payload: unknown;
          try {
            payload = JSON.parse(await pending.current.text());
          } catch {
            throw new Error("That file isn't a portable export");
          }
          init = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...(payload as object), password: pw }),
          };
        }
        const res = await fetch(spec.endpoint, init);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || spec.importError);
        await api.reload();
        notify().success(spec.importSuccess);
      }
    } catch (e) {
      notify().error((e as Error).message);
    } finally {
      pending.current = null;
      setBusyAction(null);
    }
  };

  const isExport = ask?.direction === "export";
  const busy = busyAction !== null;
  const isBusy = (kind: BackupKind, direction: "export" | "import") =>
    busyAction?.kind === kind && busyAction.direction === direction;

  return (
    <SettingsSection id="backup" icon="save" title="Backup">
      <SettingRow
        title="Download full backup"
        hint="Complete archive of your database and credentials key (.tar.gz). Contains your secrets, so keep it safe."
      >
        <Button
          size="sm"
          icon="download"
          loading={isBusy("archive", "export")}
          disabled={busy}
          onClick={() => setAsk({ kind: "archive", direction: "export" })}
        >
          Download
        </Button>
      </SettingRow>
      <SettingRow
        title="Restore full backup"
        hint="Replaces the database and credentials key from a .tar.gz backup archive."
      >
        <FileButton
          size="sm"
          icon="upload"
          accept={BACKUP_SPECS.archive.accept}
          loading={isBusy("archive", "import")}
          disabled={busy}
          onSelect={(f) => setRestoreConfirm({ file: f, kind: "archive" })}
        >
          Restore
        </FileButton>
      </SettingRow>
      <SettingRow
        title="Portable export"
        hint="Plain JSON export for moving between instances or restoring a 9router backup. Contains your secrets."
      >
        <span className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            icon="download"
            loading={isBusy("json", "export")}
            disabled={busy}
            onClick={() => setAsk({ kind: "json", direction: "export" })}
          >
            Export JSON
          </Button>
          <FileButton
            size="sm"
            icon="upload"
            accept={BACKUP_SPECS.json.accept}
            loading={isBusy("json", "import")}
            disabled={busy}
            onSelect={(f) => setRestoreConfirm({ file: f, kind: "json" })}
          >
            Import JSON
          </FileButton>
        </span>
      </SettingRow>
      <SettingRow
        title="Stored in"
        hint="Set DATA_DIR when starting the app to keep it somewhere else."
      >
        <code className="font-mono text-[12px] text-text-muted">~/.regent/db/data.sqlite</code>
      </SettingRow>

      <ConfirmDialog
        open={!!restoreConfirm}
        onClose={() => setRestoreConfirm(null)}
        title="Replace everything?"
        message={
          restoreConfirm
            ? BACKUP_SPECS[restoreConfirm.kind].confirmMessage(restoreConfirm.file.name)
            : ""
        }
        confirmText="Restore"
        confirmIcon="upload"
        onConfirm={() => {
          if (!restoreConfirm) return;
          pending.current = restoreConfirm.file;
          const kind = restoreConfirm.kind;
          setRestoreConfirm(null);
          setAsk({ kind, direction: "import" });
        }}
      />
      <Dialog
        open={!!ask}
        onClose={() => {
          setAsk(null);
          setPassword("");
        }}
        title="Confirm it's you"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsk(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon={isExport ? "download" : "upload"}
              disabled={!password}
              onClick={() => void run()}
            >
              {isExport ? "Download" : "Restore"}
            </Button>
          </>
        }
      >
        <Field label="Dashboard password">
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && password && void run()}
          />
        </Field>
      </Dialog>
    </SettingsSection>
  );
}

export function About() {
  const [stop, setStop] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = (APP_CONFIG as { forkedFrom?: { version: string } }).forkedFrom;
  const update = useUpdate().info?.update;
  return (
    <SettingsSection id="about" icon="info" title="About">
      <SettingRow
        title="Elizabeth's Proxy"
        hint={
          <>
            v{APP_CONFIG.version}
            {base ? ` · based on 9router ${base.version}` : ""}
            {update && (
              <>
                {" · "}
                <a
                  href={update.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-text underline underline-offset-2"
                >
                  v{update.version} available
                </a>
              </>
            )}
          </>
        }
      >
        <Button
          size="sm"
          variant="ghost"
          icon="open_in_new"
          onClick={() =>
            window.open(
              "https://github.com/leon-marzahn/regent/releases",
              "_blank",
              "noopener,noreferrer",
            )
          }
        >
          Release notes
        </Button>
      </SettingRow>
      <SettingRow title="Sign out" hint="Ends this dashboard session in this browser.">
        <Button size="sm" icon="logout" onClick={() => void logout()}>
          Sign out
        </Button>
      </SettingRow>
      <SettingRow
        title="Stop Elizabeth's Proxy"
        hint="Shuts down the gateway and this dashboard. Nothing can use it until you start it again."
      >
        <Button size="sm" variant="danger" icon="power_settings_new" onClick={() => setStop(true)}>
          Stop
        </Button>
      </SettingRow>
      <ConfirmDialog
        open={stop}
        onClose={() => setStop(false)}
        loading={busy}
        title={STOP_APP.title}
        message={STOP_APP.message}
        confirmText={STOP_APP.confirm}
        confirmIcon="power_settings_new"
        onConfirm={async () => {
          setBusy(true);
          await stopApp();
          setBusy(false);
          setStop(false);
        }}
      />
    </SettingsSection>
  );
}
