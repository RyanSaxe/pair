/** Loads and saves the hub's theme config, applying each confirmed change. */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ThemeMode, ThemePresetId } from "@ryansaxe/pair-protocol";
import {
  applyOverlayThemeToDom,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
} from "../store/overlayTheme.ts";

export type ThemeConfigSync = ReturnType<typeof useThemeConfigSync>;

interface ThemePatch {
  readonly preset?: ThemePresetId;
  readonly mode?: ThemeMode;
}

export function useThemeConfigSync(options: {
  readonly hubBase: string;
  readonly hostElement: HTMLElement;
}) {
  const { hubBase, hostElement } = options;
  const [theme, setTheme] = useState(() =>
    readInitialOverlayTheme(hostElement),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const lastConfirmedRef = useRef(theme);
  const configUrl = `${hubBase}/api/config`;

  const confirm = (raw: unknown): void => {
    const parsed = parseThemeConfigResponse(raw);
    if (!parsed) return;
    const confirmed = { preset: parsed.preset, mode: parsed.mode };
    lastConfirmedRef.current = confirmed;
    setTheme(confirmed);
    applyOverlayThemeToDom(parsed, hostElement);
  };
  const onLoaded = useEffectEvent(confirm);

  useEffect(() => {
    let active = true;
    void fetch(configUrl, { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        if (active && reqSeqRef.current === 0) onLoaded(raw);
      })
      .catch(() => undefined);
    return (): void => {
      active = false;
    };
  }, [configUrl]);

  const patchTheme = (patch: ThemePatch): void => {
    const seq = ++reqSeqRef.current;
    const isLatest = (): boolean => seq === reqSeqRef.current;
    setError(null);
    setSaving(true);
    setTheme((prev) => ({ ...prev, ...patch }));
    void fetch(configUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: patch }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw: unknown = await res.json();
        if (isLatest()) confirm(raw);
      })
      .catch(() => {
        if (!isLatest()) return;
        setTheme(lastConfirmedRef.current);
        setError("Could not save appearance settings. Check connection.");
      })
      .finally(() => {
        if (isLatest()) setSaving(false);
      });
  };

  return { ...theme, saving, error, patchTheme };
}
