/** Which of several independent disclosures are open, keyed by id. */
import { useCallback, useState } from "react";

export function useDisclosureSet(initial: readonly string[] = []): {
  readonly openIds: ReadonlySet<string>;
  readonly toggle: (id: string) => void;
} {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(
    () => new Set(initial),
  );
  const toggle = useCallback((id: string): void => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  return { openIds, toggle };
}
