import assert from "node:assert/strict";
import test from "node:test";
import { detectDocumentTheme } from "../src/compat/theme.ts";

interface MockStyle {
  readonly backgroundColor: string;
  readonly colorScheme: string;
}

interface MockEnvOptions {
  readonly dataTheme?: string | null;
  readonly rootClasses?: readonly string[];
  readonly rootStyle?: Partial<MockStyle>;
  readonly bodyStyle?: Partial<MockStyle>;
  readonly prefersDark?: boolean;
}

function normalizeStyle(style?: Partial<MockStyle>): MockStyle {
  return {
    backgroundColor: style?.backgroundColor ?? "rgba(0, 0, 0, 0)",
    colorScheme: style?.colorScheme ?? "normal",
  };
}

function restoreGlobalProp(
  key: "document" | "window",
  prev: PropertyDescriptor | undefined,
): void {
  if (prev) {
    Object.defineProperty(globalThis, key, prev);
  } else {
    Reflect.deleteProperty(globalThis, key);
  }
}

function withMockDom(options: MockEnvOptions, run: () => void): void {
  const rootClasses = new Set(options.rootClasses ?? []);
  const rootEl = {
    getAttribute(name: string): string | null {
      return name === "data-theme" ? (options.dataTheme ?? null) : null;
    },
    classList: {
      contains(cls: string): boolean {
        return rootClasses.has(cls);
      },
    },
  };
  const bodyEl = {};
  const rootStyle = normalizeStyle(options.rootStyle);
  const bodyStyle = normalizeStyle(options.bodyStyle);
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "document", {
    value: { documentElement: rootEl, body: bodyEl },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: {
      getComputedStyle(el: unknown): MockStyle {
        return el === bodyEl ? bodyStyle : rootStyle;
      },
      matchMedia(query: string): { matches: boolean } {
        return {
          matches:
            query === "(prefers-color-scheme: dark)" &&
            Boolean(options.prefersDark),
        };
      },
    },
    configurable: true,
    writable: true,
  });
  try {
    run();
  } finally {
    restoreGlobalProp("document", prevDoc);
    restoreGlobalProp("window", prevWin);
  }
}

void test("detectDocumentTheme prioritizes explicit data-theme/class and opaque background luminance", () => {
  withMockDom(
    {
      dataTheme: "dark",
      bodyStyle: { backgroundColor: "rgb(255, 255, 255)" },
      prefersDark: false,
    },
    () => {
      assert.equal(detectDocumentTheme(), "dark");
    },
  );

  withMockDom(
    {
      rootClasses: ["light"],
      bodyStyle: { backgroundColor: "rgb(10, 10, 14)" },
      prefersDark: true,
    },
    () => {
      assert.equal(detectDocumentTheme(), "light");
    },
  );

  withMockDom(
    {
      bodyStyle: { backgroundColor: "rgb(24, 24, 37)" },
      rootStyle: { colorScheme: "light" },
      prefersDark: false,
    },
    () => {
      assert.equal(detectDocumentTheme(), "dark");
    },
  );

  withMockDom(
    {
      bodyStyle: { backgroundColor: "rgb(248, 247, 244)" },
      rootStyle: { colorScheme: "light dark" },
      prefersDark: true,
    },
    () => {
      assert.equal(detectDocumentTheme(), "light");
    },
  );
});

void test("detectDocumentTheme treats transparent pages without dark color-scheme as light even on dark OS", () => {
  for (const scheme of ["normal", "light", ""]) {
    withMockDom(
      {
        rootStyle: { colorScheme: scheme },
        bodyStyle: { colorScheme: scheme },
        prefersDark: true,
      },
      () => {
        assert.equal(
          detectDocumentTheme(),
          "light",
          `expected light for transparent page with color-scheme="${scheme}"`,
        );
      },
    );
  }
});

void test("detectDocumentTheme uses prefers-color-scheme on transparent pages only when color-scheme includes dark", () => {
  for (const scheme of ["dark", "light dark", "dark light", "only dark"]) {
    withMockDom(
      {
        rootStyle: { colorScheme: scheme },
        bodyStyle: { colorScheme: "normal" },
        prefersDark: true,
      },
      () => {
        assert.equal(
          detectDocumentTheme(),
          "dark",
          `expected dark for color-scheme="${scheme}" on dark OS`,
        );
      },
    );

    withMockDom(
      {
        rootStyle: { colorScheme: scheme },
        bodyStyle: { colorScheme: "normal" },
        prefersDark: false,
      },
      () => {
        assert.equal(
          detectDocumentTheme(),
          "light",
          `expected light for color-scheme="${scheme}" on light OS`,
        );
      },
    );
  }

  withMockDom(
    {
      rootStyle: { colorScheme: "normal" },
      bodyStyle: { colorScheme: "light dark" },
      prefersDark: true,
    },
    () => {
      assert.equal(detectDocumentTheme(), "dark");
    },
  );
});
