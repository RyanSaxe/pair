import type {
  NotificationItem,
  Thread,
  ThreadMessage,
  ThreadState,
} from "@pair/protocol";
import {
  createCloseButton,
  createEl,
  createIcon,
  createLoadingRow,
} from "./dom-utils.ts";
import { groupThreadsByState, splitNotifications } from "./state.ts";
import type { BellTab, OverlayState, ThreadGroups } from "./state.ts";

export interface BellRenderHandlers {
  readonly onClose: () => void;
  readonly onToggleFocus: () => void;
  readonly onSelectTab: (tab: BellTab) => void;
  readonly onSelectThreadFilter: (filter: ThreadState) => void;
  readonly onOpenNotification: (item: NotificationItem) => void;
  readonly onSelectThread: (threadId: string | null) => void;
  readonly onReplyThread: (threadId: string, text: string) => void;
  readonly onAgreeThread: (threadId: string) => void;
  readonly onJumpToThread: (thread: Thread) => void;
}

const THREAD_HINTS: Readonly<Record<ThreadState, string>> = {
  unread: "The agent replied and you have not opened it.",
  replying: "The agent is writing a reply now.",
  waiting: "You sent it. The agent has not replied yet.",
  resolved: "You or the agent closed it.",
};

const THREAD_STATES: readonly ThreadState[] = [
  "unread",
  "replying",
  "waiting",
  "resolved",
];

function renderNotificationRow(options: {
  doc: Document;
  item: NotificationItem;
  isElsewhere: boolean;
  onOpen: (item: NotificationItem) => void;
}): HTMLButtonElement {
  const { doc, item, isElsewhere, onOpen } = options;
  const children: Node[] = [
    createEl(doc, "span", { className: item.unread ? "u" : "u read" }),
    createEl(doc, "span", { className: "t", text: item.title }),
    createEl(doc, "span", { className: "s", text: item.summary }),
  ];
  if (isElsewhere) {
    children.push(
      createEl(doc, "span", {
        className: "go",
        children: [doc.createTextNode("Jump"), createIcon(doc, "jump")],
      }),
    );
  }
  const btn = createEl(doc, "button", {
    className: "n-row",
    attrs: { type: "button", "data-notification-id": item.id },
    children,
  });
  btn.addEventListener("click", () => {
    onOpen(item);
  });
  return btn;
}

function renderUpdatesTab(
  doc: Document,
  state: OverlayState,
  handlers: BellRenderHandlers,
): HTMLDivElement {
  const body = createEl(doc, "div", { className: "sheet-b" });
  if (state.loading.notifications) {
    body.append(createLoadingRow(doc, "Loading notifications..."));
  }
  const { here, elsewhere } = splitNotifications(
    state.notifications,
    state.targetId,
  );

  body.append(
    createEl(doc, "div", {
      className: "grp",
      children: [
        createEl(doc, "b", { text: "Here" }),
        createEl(doc, "small", { text: state.title }),
      ],
    }),
  );

  if (here.length === 0) {
    body.append(
      createEl(doc, "div", {
        className: "calm",
        text: "Nothing new on this page.",
      }),
    );
  } else {
    for (const item of here) {
      body.append(
        renderNotificationRow({
          doc,
          item,
          isElsewhere: false,
          onOpen: handlers.onOpenNotification,
        }),
      );
    }
  }

  body.append(
    createEl(doc, "div", {
      className: "grp",
      children: [
        createEl(doc, "b", { text: "Elsewhere" }),
        createEl(doc, "small", { text: "other targets" }),
      ],
    }),
  );

  if (state.focusMute) {
    const noun = elsewhere.length === 1 ? "update waits" : "updates wait";
    body.append(
      createEl(doc, "div", {
        className: "calm",
        text: `Focus is on. ${elsewhere.length} ${noun} here and the Bell stays quiet for them.`,
      }),
    );
    return body;
  }

  if (elsewhere.length === 0) {
    body.append(
      createEl(doc, "div", {
        className: "calm",
        text: "No updates from other targets.",
      }),
    );
    return body;
  }

  for (const item of elsewhere) {
    body.append(
      renderNotificationRow({
        doc,
        item,
        isElsewhere: true,
        onOpen: handlers.onOpenNotification,
      }),
    );
  }
  return body;
}

function renderThreadMessageCard(
  doc: Document,
  msg: ThreadMessage,
): HTMLDivElement {
  const isAgent = msg.author === "agent";
  return createEl(doc, "div", {
    className: isAgent ? "thread-msg agent" : "thread-msg",
    children: [
      createEl(doc, "div", {
        className: "thread-msg-meta",
        children: [
          createEl(doc, "span", { text: isAgent ? "Agent" : "You" }),
          createEl(doc, "span", { text: msg.agreed ? "Agreed" : "" }),
        ],
      }),
      createEl(doc, "div", { text: msg.text ?? "(attachment)" }),
    ],
  });
}

function renderThreadDetail(options: {
  doc: Document;
  thread: Thread;
  isOffscreen: boolean;
  handlers: BellRenderHandlers;
}): HTMLDivElement {
  const { doc, thread, isOffscreen, handlers } = options;
  const wrap = createEl(doc, "div", { className: "thread-detail" });

  const backBtn = createEl(doc, "button", {
    className: "btn sm quiet",
    text: "← All threads",
    attrs: { type: "button" },
  });
  backBtn.addEventListener("click", () => {
    handlers.onSelectThread(null);
  });

  const jumpBtn = createEl(doc, "button", {
    className: "btn sm",
    text: isOffscreen ? "Off-screen anchor" : "Jump to anchor",
    attrs: { type: "button" },
  });
  jumpBtn.addEventListener("click", () => {
    handlers.onJumpToThread(thread);
  });

  const topRow = createEl(doc, "div", {
    className: "sheet-h",
    children: [backBtn, jumpBtn],
  });
  topRow.style.padding = "0";
  wrap.append(topRow);

  if (thread.anchor.quote) {
    const quote = createEl(doc, "div", {
      className: "quote-box",
      text: thread.anchor.quote,
    });
    quote.style.margin = "0";
    wrap.append(quote);
  }

  for (const msg of thread.messages) {
    wrap.append(renderThreadMessageCard(doc, msg));
  }

  const replyInput = createEl(doc, "input", {
    className: "field",
    attrs: {
      type: "text",
      placeholder: "Reply in thread...",
      "aria-label": "Reply in thread",
    },
  });
  const submitReply = (): void => {
    const value = replyInput.value.trim();
    if (value.length === 0) return;
    replyInput.value = "";
    handlers.onReplyThread(thread.id, value);
  };
  replyInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") {
      evt.preventDefault();
      submitReply();
    }
  });

  const replyBtn = createEl(doc, "button", {
    className: "btn sm primary",
    text: "Reply",
    attrs: { type: "button" },
  });
  replyBtn.addEventListener("click", submitReply);

  const actions = createEl(doc, "div", {
    className: "sheet-f",
    children: [replyBtn],
  });
  actions.style.padding = "4px 0 0";

  if (thread.state !== "resolved") {
    const agreeBtn = createEl(doc, "button", {
      className: "btn sm",
      text: "Agree & resolve",
      attrs: { type: "button" },
    });
    agreeBtn.addEventListener("click", () => {
      handlers.onAgreeThread(thread.id);
    });
    actions.prepend(agreeBtn);
  }

  wrap.append(replyInput, actions);
  return wrap;
}

function renderThreadFilterChips(options: {
  doc: Document;
  groups: ThreadGroups;
  activeFilter: ThreadState;
  onSelect: (filter: ThreadState) => void;
}): HTMLDivElement {
  const { doc, groups, activeFilter, onSelect } = options;
  const chips = createEl(doc, "div", { className: "chips" });
  for (const status of THREAD_STATES) {
    const label = status.slice(0, 1).toUpperCase() + status.slice(1);
    const chip = createEl(doc, "button", {
      className: "chip",
      attrs: {
        type: "button",
        "aria-pressed": String(status === activeFilter),
      },
      children: [
        doc.createTextNode(label),
        createEl(doc, "small", { text: String(groups[status].length) }),
      ],
    });
    chip.addEventListener("click", () => {
      onSelect(status);
    });
    chips.append(chip);
  }
  return chips;
}

function renderThreadRow(options: {
  doc: Document;
  thread: Thread;
  isOffscreen: boolean;
  onSelect: (id: string) => void;
}): HTMLButtonElement {
  const { doc, thread, isOffscreen, onSelect } = options;
  const latest = thread.messages[thread.messages.length - 1];
  const title = thread.anchor.quote || latest?.text || `Thread ${thread.id}`;
  const count = thread.messages.length;
  const plural = count === 1 ? "msg" : "msgs";
  const sub = isOffscreen
    ? `${count} ${plural} · off-screen`
    : `${count} ${plural}`;
  const children: Node[] = [
    createEl(doc, "span", {
      className: thread.state === "unread" ? "u" : "u read",
    }),
    createEl(doc, "span", { className: "t", text: title.slice(0, 72) }),
    createEl(doc, "span", { className: "s", text: sub }),
  ];
  if (isOffscreen) {
    children.push(
      createEl(doc, "span", { className: "badge warn", text: "Off-screen" }),
    );
  }
  const row = createEl(doc, "button", {
    className: "n-row",
    attrs: { type: "button", "data-thread-id": thread.id },
    children,
  });
  row.addEventListener("click", () => {
    onSelect(thread.id);
  });
  return row;
}

function renderThreadsTab(
  doc: Document,
  state: OverlayState,
  handlers: BellRenderHandlers,
): HTMLDivElement {
  const body = createEl(doc, "div", { className: "sheet-b" });
  if (state.loading.threads) {
    body.append(createLoadingRow(doc, "Loading threads..."));
  }
  const offscreenSet = new Set(state.offscreenThreadIds);
  const selected = state.activeThreadId
    ? state.threads.find((t) => t.id === state.activeThreadId)
    : undefined;
  if (selected) {
    body.append(
      renderThreadDetail({
        doc,
        thread: selected,
        isOffscreen: offscreenSet.has(selected.id),
        handlers,
      }),
    );
    return body;
  }

  const groups = groupThreadsByState(state.threads);
  body.append(
    renderThreadFilterChips({
      doc,
      groups,
      activeFilter: state.threadFilter,
      onSelect: handlers.onSelectThreadFilter,
    }),
    createEl(doc, "div", {
      className: "calm",
      text: THREAD_HINTS[state.threadFilter],
    }),
  );

  const visible = groups[state.threadFilter];
  if (visible.length === 0) {
    body.append(
      createEl(doc, "div", {
        className: "calm",
        text: "No threads in this state.",
      }),
    );
    return body;
  }

  for (const thread of visible) {
    body.append(
      renderThreadRow({
        doc,
        thread,
        isOffscreen: offscreenSet.has(thread.id),
        onSelect: handlers.onSelectThread,
      }),
    );
  }
  return body;
}

export function renderBellModal(
  doc: Document,
  state: OverlayState,
  handlers: BellRenderHandlers,
): HTMLDivElement {
  const focusSwitch = createEl(doc, "button", {
    className: "switch",
    attrs: {
      type: "button",
      role: "switch",
      "aria-checked": String(state.focusMute),
      title: "Mute updates from other targets",
      "data-pair-focus-mute": "1",
    },
    children: [doc.createTextNode("Focus"), createEl(doc, "i")],
  });
  focusSwitch.addEventListener("click", handlers.onToggleFocus);

  const headerRight = createEl(doc, "div", {
    children: [focusSwitch, createCloseButton(doc, handlers.onClose)],
  });
  headerRight.style.display = "flex";
  headerRight.style.alignItems = "center";
  headerRight.style.gap = "8px";

  const header = createEl(doc, "div", {
    className: "sheet-h",
    children: [createEl(doc, "b", { text: "Notifications" }), headerRight],
  });

  const updatesTab = createEl(doc, "button", {
    text: "Updates",
    attrs: {
      type: "button",
      role: "tab",
      "aria-selected": String(state.bellTab === "updates"),
    },
  });
  updatesTab.addEventListener("click", () => {
    handlers.onSelectTab("updates");
  });

  const threadsTab = createEl(doc, "button", {
    text: "Threads",
    attrs: {
      type: "button",
      role: "tab",
      "aria-selected": String(state.bellTab === "threads"),
    },
  });
  threadsTab.addEventListener("click", () => {
    handlers.onSelectTab("threads");
  });

  const tabs = createEl(doc, "div", {
    className: "tabs",
    attrs: { role: "tablist" },
    children: [updatesTab, threadsTab],
  });

  const body =
    state.bellTab === "updates"
      ? renderUpdatesTab(doc, state, handlers)
      : renderThreadsTab(doc, state, handlers);

  return createEl(doc, "div", {
    className: "sheet",
    attrs: {
      role: "dialog",
      "aria-label": "Notifications",
      "data-pair-modal": "bell",
    },
    children: [header, tabs, body],
  });
}
