import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSync } from "../Connected.js";
import { normalize } from "../calendars.js";
import { isTestDemo } from "../demoPruebas.js";
import {
  clearPageDrafts,
  clearSettingsDrafts,
  DraftPage,
  hasPageDrafts,
  hasSettingsDrafts,
  rememberSettingsPage,
} from "../drafts.js";
import { forgetImport } from "../importUndo.js";
import { useStore } from "../store.js";
import { Account } from "./Account.js";
import { useUi } from "./Appearance.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { resumeFirstSteps } from "./FirstSteps.js";
import { ChevronLeft, SettingsIcons as I, Marks, SearchIcon } from "./icons.js";
import { useModal } from "./modal.js";
import { SectionOpen } from "./Section.js";
import { ScreenEscape, useSettingsHistory } from "./settingsHistory.js";
import { Notices } from "./settingsNotices.js";
import {
  EXTRA_WORDS,
  type Group,
  KEYWORDS,
  type Page,
  type PageId,
  settingsGroups,
} from "./settingsPages.js";
import { matches, Results, Row, useOwner } from "./settingsRows.js";
import { todayCard, useToday } from "./settingsToday.js";
import { useFocusInPlace } from "./useFocusInPlace.js";

export type { PageId } from "./settingsPages.js";

type Extra = Record<"weeklyRow" | "stepsRow" | "resetRow" | "outRow", ReactNode>;

interface Entry {
  key: string;
  words: string;
  row: ReactNode;
}

const extraEntry = (key: keyof typeof EXTRA_WORDS, title: string, row: ReactNode): Entry[] =>
  row ? [{ key, words: `${title} ${EXTRA_WORDS[key]}`, row }] : [];

const pagesOf = (g: Group) => g.pages.filter((p): p is Page => !!p);

function searchEntries(
  groups: Group[],
  account: Page | null,
  pageRow: (p: Page) => ReactNode,
  extra: Extra,
): Entry[] {
  const entry = (p: Page) => ({
    key: p.id,
    words: `${p.title} ${KEYWORDS[p.id]}`,
    row: pageRow(p),
  });
  return [
    ...groups.flatMap((g) => [
      ...(g.label === "Planificar"
        ? extraEntry("weekly", "Planificación semanal", extra.weeklyRow)
        : []),
      ...pagesOf(g).map(entry),
      ...(g.label === "Cuenta"
        ? [
            ...extraEntry("steps", "Primeros pasos", extra.stepsRow),
            ...extraEntry("reset", "Reiniciar demo", extra.resetRow),
            ...extraEntry("out", "Salir", extra.outRow),
          ]
        : []),
    ]),
    ...(account ? [entry(account)] : []),
  ];
}

/** Every word typed must start a word of the entry (so «dia» finds días but not «media»). */
function search(entries: Entry[], query: string) {
  const terms = normalize(query).split(" ").filter(Boolean);
  if (!terms.length) return null;
  return entries.filter((e) => {
    const words = normalize(e.words).split(" ");
    return terms.every((t) => words.some((w) => w.startsWith(t)));
  });
}

function groupSection(g: Group, pageRow: (p: Page) => ReactNode, extra: Extra) {
  const shown = pagesOf(g);
  const weekly = g.label === "Planificar" && extra.weeklyRow;
  if (!shown.length && !weekly) return null;
  return (
    <section key={g.label} aria-label={g.label}>
      <div className="section-title">{g.label}</div>
      <div className="settings-group">
        {weekly}
        {shown.map(pageRow)}
        {g.label === "Cuenta" && (
          <>
            {extra.stepsRow}
            {extra.resetRow}
            {extra.outRow}
          </>
        )}
      </div>
    </section>
  );
}

/** Bounded: a stalled request must not keep the account from signing out. */
const flushInTime = (sync: NonNullable<ReturnType<typeof useSync>>) =>
  Promise.race([sync.flush(true), new Promise<boolean>((r) => setTimeout(r, 3000, false))]);

const confirmLoss = () =>
  window.confirm(
    "Hay cambios que todavía no se guardaron (sin internet). Si salís ahora, se pierden. ¿Salir igual?",
  );

/** «Salir»: what is pending is saved first. */
function useSignOut(onSignOut: (() => void) | undefined) {
  const { dispatch } = useStore();
  const sync = useSync();
  // Signing out wipes this device's copy: save what is pending first, and if that is not
  // possible (offline), say so before it is lost.
  const leaving = useRef(false);
  const leave = async () => {
    // A second tap while the save is awaited would open a second confirmation.
    if (!onSignOut || leaving.current) return;
    leaving.current = true;
    const saved = sync ? await flushInTime(sync) : true;
    if (!saved && !confirmLoss()) {
      leaving.current = false;
      return;
    }
    // The ↶ starts empty the next time (SPEC §14): its history is emptied, and saved, first.
    forgetImport();
    flushSync(() => {
      dispatch({ type: "forgetHistory" });
    });
    if (sync && saved) await flushInTime(sync);
    // Whatever save is still running must not write this device's copy after it is wiped.
    sync?.seal();
    onSignOut();
  };
  return leave;
}

/** The focus follows the screen: «Ajustes» on a section, its row again on the way back. */
function useScreenFocus(sheet: RefObject<HTMLDivElement | null>, initialPage?: PageId) {
  const back = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<PageId, HTMLButtonElement>());
  /** Where the list was scrolled when a screen opened, to come back to it. */
  const listScroll = useRef(0);
  // Opened straight on a screen (a meal's «Mi semana»): Back still lands on its row.
  const opened = useRef<PageId | null>(initialPage ?? null);
  /**
   * What was tapped to open a screen (a notice's button; rows are found by id), to
   * focus it again. Passed in: Safari does not focus a button that is tapped.
   */
  const trigger = useRef<HTMLElement | null>(null);
  const opening = (id: PageId, from?: HTMLElement) => {
    trigger.current = from ?? null;
    listScroll.current = sheet.current?.scrollTop ?? 0;
    opened.current = id;
  };
  const rowRef = (id: PageId) => (el: HTMLButtonElement | null) => {
    if (el) rows.current.set(id, el);
    else rows.current.delete(id);
  };
  const toPage = () => {
    if (sheet.current) sheet.current.scrollTop = 0;
    back.current?.focus({ preventScroll: true });
  };
  const toRow = () => {
    const id = opened.current;
    if (!id) return;
    opened.current = null;
    if (sheet.current) sheet.current.scrollTop = listScroll.current;
    const target = trigger.current?.isConnected ? trigger.current : rows.current.get(id);
    trigger.current = null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  };
  return { back, opening, rowRef, toPage, toRow };
}

function useFollowFocus(focus: ReturnType<typeof useScreenFocus>, page: PageId | null) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the screen changes
  useEffect(() => {
    if (page) focus.toPage();
    else focus.toRow();
  }, [page]);
}

/** «Primeros pasos», where there is a guide to show. */
function guideRow(offered: boolean, owner: string | undefined, onClose: () => void) {
  if (!offered) return undefined;
  return () => {
    // The guide comes back on the week (SPEC §14).
    resumeFirstSteps(owner);
    onClose();
  };
}

/** Escape goes one step back: the screen's form, then the search, then Ajustes. */
function onEscape(x: {
  page: PageId | null;
  inner: () => void;
  query: string;
  clearSearch: () => void;
  askClose: () => void;
}) {
  if (x.page) x.inner();
  // A search with text: the first Escape clears it, the second closes.
  else if (x.query !== "") x.clearSearch();
  else x.askClose();
}

/** The search's results while there is one typed, else the whole list. */
function listBody(found: Entry[] | null, query: string, onClear: () => void, all: () => ReactNode) {
  if (!found) return all();
  return <Results rows={found.map((e) => e.row)} query={query} onClear={onClear} />;
}

const resultCount = (id: string, found: Entry[] | null) => (
  <p id={id} className="sr-only" aria-live="polite">
    {found ? matches(found.length) : ""}
  </p>
);

function accountPage(onSignOut: (() => void) | undefined): Page {
  return {
    id: "account",
    title: "Revocar todo y borrar la cuenta",
    icon: I.trash,
    danger: true,
    content: <Account onDeleted={onSignOut} />,
  };
}

/** The rows that are not screens, once each: the groups and the search show the same ones. */
function extraRows(on: {
  onWeeklyPlan?: () => void;
  onSteps?: () => void;
  onReset?: () => void;
  onLeave?: () => void;
}): Extra {
  return {
    weeklyRow: on.onWeeklyPlan && (
      <Row key="weekly" icon={I.plan} label="Planificación semanal" onClick={on.onWeeklyPlan} />
    ),
    stepsRow: on.onSteps && (
      <Row key="steps" icon={I.flag} label="Primeros pasos" onClick={on.onSteps} />
    ),
    resetRow: on.onReset && (
      <Row key="reset" icon={I.repeat} label="Reiniciar demo" onClick={on.onReset} />
    ),
    outRow: on.onLeave && <Row key="out" icon={I.out} label="Salir" onClick={on.onLeave} />,
  };
}

function pageBody(
  p: Page,
  shown: boolean,
  back: RefObject<HTMLButtonElement | null>,
  onBack: () => void,
  escapeSlot: RefObject<(() => void) | null>,
) {
  return (
    <>
      <button
        ref={shown ? back : undefined}
        type="button"
        className="settings-back"
        aria-label="Volver a Ajustes"
        onClick={onBack}
      >
        <ChevronLeft /> Ajustes
      </button>
      <h2>{p.title}</h2>
      <DraftPage.Provider value={p.id}>
        <SectionOpen.Provider value={shown}>
          <ScreenEscape.Provider value={shown ? escapeSlot : null}>
            {p.content}
          </ScreenEscape.Provider>
        </SectionOpen.Provider>
      </DraftPage.Provider>
    </>
  );
}

export function Settings({
  onClose,
  onReset,
  onSignOut,
  onWeeklyPlan,
  initialPage,
  initialActivity,
}: {
  /** A screen to open on, e.g. «Mi semana» from a meal. */
  initialPage?: PageId;
  /** The materia or rutina to open on, when `initialPage` is «Materias». */
  initialActivity?: string;
  onClose: () => void;
  onReset?: () => void;
  onSignOut?: () => void;
  onWeeklyPlan?: () => void;
}) {
  const { data, now } = useStore();
  const sync = useSync();
  const owner = useOwner();
  const leave = useSignOut(onSignOut);
  const today = useToday();

  const sheet = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PageId | null>(initialPage ?? null);
  const [query, setQuery] = useState("");
  const searchBox = useRef<HTMLInputElement>(null);
  useFocusInPlace(searchBox);
  const resultsId = useId();
  const focus = useScreenFocus(sheet, initialPage);
  const open = (id: PageId, from?: HTMLElement) => {
    focus.opening(id, from);
    setPage(id);
  };
  const toList = () => {
    setPage(null);
  };
  // Leaving Ajustes with something typed and unsaved asks first (SPEC §14); a reload
  // brings back the screen that was open (the drafts are kept on the device).
  const [asking, setAsking] = useState<false | "close" | "back">(false);
  const askClose = () => {
    hasSettingsDrafts() || today.edited ? setAsking("close") : onClose();
  };
  // Leaving a screen with its form half filled asks too (Escape, pulling the sheet, «‹ Ajustes»),
  // as ✕ and the backdrop do; «Descartar» wipes that screen's form and lands on the list.
  const [epochs, setEpochs] = useState<Record<string, number>>({});
  const askBack = () => {
    page && hasPageDrafts(page) ? setAsking("back") : close();
  };
  useEffect(() => {
    rememberSettingsPage(page);
  }, [page]);
  const popScreen = useSettingsHistory(page, toList, onClose);
  // A form inside a screen (a new routine) takes Escape one level back, to its own list.
  const screenEscape = useRef<(() => void) | null>(null);
  const close = () => {
    popScreen();
    toList();
  };
  // A real modal (inert behind, Escape anywhere, focus back to the gear on closing).
  const justOpened = useModal(
    sheet,
    () => {
      onEscape({ page, inner: screenEscape.current ?? askBack, query, clearSearch, askClose });
    },
    !initialPage,
    () => document.querySelector<HTMLElement>('button[aria-label="Ajustes"]'),
  );

  useFollowFocus(focus, page);

  const testDemo = !sync && isTestDemo();
  const ui = useUi();
  const groups = settingsGroups({ data, now, sync, owner, ui, testDemo, open, initialActivity });
  const pages = groups.flatMap((g) => g.pages.filter((p): p is Page => !!p));
  const account = sync ? accountPage(onSignOut) : null;
  const all = account ? [...pages, account] : pages;
  const current = all.find((p) => p.id === page);
  const pageRow = (p: Page) => (
    <Row
      key={p.id}
      icon={p.icon}
      label={p.title}
      value={p.value}
      danger={p.danger}
      onClick={() => {
        open(p.id);
      }}
      rowRef={focus.rowRef(p.id)}
    />
  );
  const extra = extraRows({
    onWeeklyPlan,
    onReset,
    onLeave: onSignOut && (() => void leave()),
    onSteps: guideRow(!!sync || testDemo, data.owner, onClose),
  });
  /** Everything the search can reach, in the order of the list. */
  const searchable = searchEntries(groups, account, pageRow, extra);
  const found = search(searchable, query);
  const clearSearch = () => {
    setQuery("");
    searchBox.current?.focus({ preventScroll: true });
  };

  const discard = () => {
    if (asking === "back" && page) {
      clearPageDrafts(page);
      // The screen starts over, as if never opened.
      setEpochs((e) => ({ ...e, [page]: (e[page] ?? 0) + 1 }));
      setAsking(false);
      close();
      return;
    }
    clearSettingsDrafts();
    onClose();
  };

  return (
    <>
      {/* Tapping outside closes; for the keyboard and VoiceOver there is ✕ and Escape. */}
      <button
        type="button"
        className="scrim dim"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => {
          // The second tap of a double tap on the gear lands here: not a close.
          if (!justOpened()) askClose();
        }}
      />
      <div
        ref={sheet}
        className="sheet settings"
        role="dialog"
        aria-modal="true"
        aria-label={current ? current.title : "Ajustes"}
      >
        <button type="button" className="sheet-close" aria-label="Cerrar" onClick={askClose}>
          <Marks.close />
        </button>

        <div className="settings-list" hidden={!!page} inert={!!page}>
          <h2 tabIndex={-1}>Ajustes</h2>
          {/* biome-ignore lint/a11y/useSemanticElements: <search> is not a landmark before iOS 17 */}
          <div role="search" className="settings-search">
            <SearchIcon />
            <input
              ref={searchBox}
              type="search"
              aria-label="Buscar un ajuste"
              aria-describedby={resultsId}
              placeholder="Buscar: almuerzo, margen, iCloud…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
          </div>
          {resultCount(resultsId, found)}
          {listBody(found, query, clearSearch, () => (
            <>
              <Notices onOpen={open} />

              {todayCard(today, onClose)}

              {groups.map((g) => groupSection(g, pageRow, extra))}

              {account && <div className="settings-group">{pageRow(account)}</div>}
            </>
          ))}
        </div>

        {/* Every section stays mounted, so a half-filled form survives going back. */}
        {all.map((p) => (
          <div
            key={`${p.id}:${epochs[p.id] ?? 0}`}
            className="settings-page"
            hidden={page !== p.id}
            inert={page !== p.id}
          >
            {pageBody(p, page === p.id, focus.back, askBack, screenEscape)}
          </div>
        ))}
      </div>
      {asking && (
        <ConfirmDiscard
          onDiscard={discard}
          onKeep={() => {
            setAsking(false);
          }}
        />
      )}
    </>
  );
}
