// Title screen: the first thing a player sees on the game launch, drawn over the live (dimmed) Moon while the renderer
// warms up behind it; the camera circles the player's spot meanwhile (app/title-orbit.ts). Main menu (Play, How to Play, Settings, Credits), the mode choice (Solo offline:
// Continue / New game; Online: the existing online panel), a New game confirm, Credits, a rotating DOT tip, the build
// version and a fullscreen toggle. Settings / How to Play are the in-game menu surfaces (MenuHost draws them
// on top; the title goes inert meanwhile). Keyboard: arrows move focus, Escape goes back; the gamepad drives the same
// functions through `UiModule.navigate` (TITLE_NAV_ATTR). Renders nothing when the title is closed.

import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, BookOpen, Expand, Globe, Minimize, Play, RotateCcw, Settings, Sparkles, User } from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Icon, type IconComponent } from "../icons/Icon";
import { moveFocus, type NavDirection } from "../menus/focus-nav";
import { TITLE_NAV_ATTR } from "../nav-attrs";
import { failureOfCloseCode, isOnlineActive, type OnlineEntryPort } from "../online/online-model";
import { fadeTransition } from "../motion/presets";
import { formatString, GAME_TITLE, STRINGS } from "../strings";
import { useReducedMotion, useUi, useUiSelector } from "../ui-context";
import { TITLE_STRINGS as T, TITLE_TIP_INTERVAL_S } from "./title-strings";
import { useTitle, useTitleHandle, type TitleHandle, type TitleView } from "./title-store";
import styles from "./TitleScreen.module.css";

const OnlinePanel = lazy(() => import("../online/OnlinePanel"));

const ARROWS: Readonly<Record<string, NavDirection>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** Mounted by UiRoot when the app offers a title screen. `online` is the online entry port (null: Solo only). */
export function TitleScreen({ online }: { readonly online: OnlineEntryPort | null }): ReactElement | null {
  const handle = useTitleHandle();
  const open = useTitle((s) => s.open);
  const reduced = useReducedMotion();
  return (
    <AnimatePresence>
      {handle !== null && open && (
        <motion.div
          key="title"
          className={styles["root"]}
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        >
          <TitleBody handle={handle} online={online} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function TitleBody({
  handle,
  online,
}: {
  readonly handle: TitleHandle;
  readonly online: OnlineEntryPort | null;
}): ReactElement {
  const { store: uiStore } = useUi();
  const { store, port } = handle;
  const view = useTitle((s) => s.view);
  const invite = useTitle((s) => s.invite);
  const menuOpen = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null);
  const conn = useUiSelector((s) => s.session.conn);
  const closeCode = useUiSelector((s) => s.session.closeCode);
  const reduced = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);

  const openSurface = useCallback(
    (surface: "settings" | "handbook", id: string) =>
      uiStore.dispatch({ type: "menus.open", surface, focusReturnId: id }),
    [uiStore],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    event.stopPropagation(); // the game (and its hotkeys) must not see title-screen typing
    if (view === "online") return; // the online panel handles its own keys
    if (event.key === "Escape") {
      event.preventDefault();
      store.back();
      return;
    }
    const arrow = ARROWS[event.key];
    const root = rootRef.current;
    if (arrow === undefined || root === null) return;
    event.preventDefault();
    moveFocus(root, arrow);
  };

  const closeOnline = (): void => {
    // A room that opened (or is opening) means the player is going in; otherwise back to the mode choice.
    if (isOnlineActive(uiStore.getState().session.conn)) {
      store.hide();
      return;
    }
    store.setView("play");
    requestAnimationFrame(() =>
      rootRef.current?.querySelector<HTMLElement>('[data-testid="title-online"]')?.focus({ preventScroll: true }),
    );
  };

  const lostKey = conn === "lost" ? failureOfCloseCode(closeCode, false) : null;

  return (
    <div
      ref={rootRef}
      {...{ [TITLE_NAV_ATTR]: "" }}
      className={styles["frame"]}
      role="region"
      aria-label={T.region}
      data-testid="title-screen"
      data-view={view}
      tabIndex={-1}
      inert={menuOpen}
      onKeyDown={onKeyDown}
    >
      <div className={styles["backdrop"]} aria-hidden="true" />
      <div className={styles["scrollArea"]}>
        <div className={styles["column"]}>
          <header className={styles["brand"]}>
            <MoonGlyph />
            <h1 className={styles["logo"]}>{GAME_TITLE}</h1>
            <p className={styles["tagline"]}>{T.tagline}</p>
          </header>
          <AnimatePresence mode="wait" initial={false}>
            <ViewShell key={view === "online" ? "play" : view} reduced={reduced}>
              {view === "main" && <MainMenu onSurface={openSurface} onView={(v) => store.setView(v)} />}
              {(view === "play" || view === "online") && (
                <ModeChoice handle={handle} hasOnline={online !== null} invite={invite} />
              )}
              {view === "newGame" && <NewGameConfirm handle={handle} />}
              {view === "credits" && <Credits onBack={() => store.back()} />}
            </ViewShell>
          </AnimatePresence>
          {lostKey !== null && (
            <p className={styles["status"]} role="status" data-testid="title-online-lost">
              {STRINGS.online.errors[lostKey]}
            </p>
          )}
        </div>
        <footer className={styles["foot"]}>
          <span className={styles["version"]} data-testid="title-version">
            {formatString(T.version, { version: port.version })}
          </span>
          <Tip />
          <FullscreenButton />
        </footer>
      </div>
      {view === "online" && online !== null && (
        <Suspense fallback={null}>
          <OnlinePanel port={online} onClose={closeOnline} {...(invite === null ? {} : { initialInvite: invite })} />
        </Suspense>
      )}
    </div>
  );
}

/**
 * One title view. It focuses its first control when it mounts, which (AnimatePresence "wait") is after the previous view
 * has left, so keyboard and gamepad always start on something inside the title.
 */
function ViewShell({ reduced, children }: { readonly reduced: boolean; readonly children: ReactNode }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>("[data-title-first]") ?? root?.querySelector<HTMLElement>("button");
    first?.focus({ preventScroll: true });
  }, []);
  return (
    <motion.div
      ref={ref}
      className={styles["view"]}
      initial={reduced ? { opacity: 0 } : { opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0, transition: fadeTransition("in", reduced) }}
      exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
    >
      {children}
    </motion.div>
  );
}

function MenuButton({
  id,
  icon,
  label,
  hint,
  primary = false,
  first = false,
  onClick,
}: {
  readonly id: string;
  readonly icon: IconComponent;
  readonly label: string;
  readonly hint: string;
  readonly primary?: boolean;
  readonly first?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      id={id}
      type="button"
      className={`${styles["item"]} ${primary ? (styles["itemPrimary"] ?? "") : ""}`}
      data-testid={id}
      {...(first ? { "data-title-first": "" } : {})}
      onClick={onClick}
    >
      <Icon icon={icon} size={24} className={styles["itemIcon"] ?? ""} />
      <span className={styles["itemText"]}>
        <span className={styles["itemLabel"]}>{label}</span>
        <span className={styles["itemHint"]}>{hint}</span>
      </span>
    </button>
  );
}

function MainMenu({
  onSurface,
  onView,
}: {
  readonly onSurface: (surface: "settings" | "handbook", id: string) => void;
  readonly onView: (view: TitleView) => void;
}): ReactElement {
  return (
    <nav className={styles["menu"]} aria-label={T.menuLabel}>
      <MenuButton
        id="title-play"
        icon={Play}
        label={T.play}
        hint={T.playHint}
        primary
        first
        onClick={() => onView("play")}
      />
      <MenuButton
        id="title-howto"
        icon={BookOpen}
        label={T.howTo}
        hint={T.howToHint}
        onClick={() => onSurface("handbook", "title-howto")}
      />
      <MenuButton
        id="title-settings"
        icon={Settings}
        label={T.settings}
        hint={T.settingsHint}
        onClick={() => onSurface("settings", "title-settings")}
      />
      <MenuButton
        id="title-credits"
        icon={Sparkles}
        label={T.credits}
        hint={T.creditsHint}
        onClick={() => onView("credits")}
      />
    </nav>
  );
}

function BackButton({ onClick }: { readonly onClick: () => void }): ReactElement {
  return (
    <button type="button" className={styles["back"]} data-testid="title-back" onClick={onClick}>
      <Icon icon={ArrowLeft} size={20} />
      <span>{T.back}</span>
    </button>
  );
}

function Card({
  icon,
  title,
  tag,
  body,
  children,
}: {
  readonly icon: IconComponent;
  readonly title: string;
  readonly tag: string;
  readonly body: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section className={styles["card"]} aria-label={title}>
      <header className={styles["cardHead"]}>
        <Icon icon={icon} size={24} className={styles["cardIcon"] ?? ""} />
        <h2 className={styles["cardTitle"]}>{title}</h2>
        <span className={styles["cardTag"]}>{tag}</span>
      </header>
      <p className={styles["cardBody"]}>{body}</p>
      <div className={styles["cardActions"]}>{children}</div>
    </section>
  );
}

function ModeChoice({
  handle,
  hasOnline,
  invite,
}: {
  readonly handle: TitleHandle;
  readonly hasOnline: boolean;
  readonly invite: string | null;
}): ReactElement {
  const { store, port } = handle;
  const hasSave = useTitle((s) => s.hasSave);
  return (
    <div className={styles["modes"]}>
      <h2 className={styles["viewTitle"]}>{T.modeTitle}</h2>
      <div className={styles["cards"]}>
        <Card icon={User} title={T.solo.title} tag={T.solo.tag} body={T.solo.body}>
          <button
            type="button"
            className={styles["primary"]}
            data-testid="title-solo"
            data-title-first=""
            onClick={() => port.playSolo()}
          >
            <Icon icon={Play} size={20} />
            <span>{hasSave ? T.solo.continue : T.solo.start}</span>
          </button>
          {hasSave && (
            <button
              type="button"
              className={styles["secondary"]}
              data-testid="title-new-game"
              onClick={() => store.setView("newGame")}
            >
              <Icon icon={RotateCcw} size={20} />
              <span>{T.solo.newGame}</span>
            </button>
          )}
        </Card>
        {hasOnline && (
          <Card icon={Globe} title={T.online.title} tag={T.online.tag} body={T.online.body}>
            <button
              type="button"
              className={styles["primary"]}
              data-testid="title-online"
              {...(invite !== null ? { "data-invite": "pending" } : {})}
              onClick={() => store.setView("online")}
            >
              <Icon icon={Globe} size={20} />
              <span>{T.online.go}</span>
            </button>
            {invite !== null && (
              <p className={styles["cardNote"]}>{formatString(T.online.inviteReady, { code: invite })}</p>
            )}
          </Card>
        )}
      </div>
      <BackButton onClick={() => store.back()} />
    </div>
  );
}

function NewGameConfirm({ handle }: { readonly handle: TitleHandle }): ReactElement {
  const { store, port } = handle;
  return (
    <div
      className={styles["confirm"]}
      role="alertdialog"
      aria-labelledby="title-newgame-h"
      aria-describedby="title-newgame-b"
    >
      <h2 id="title-newgame-h" className={styles["viewTitle"]}>
        {T.newGame.title}
      </h2>
      <p id="title-newgame-b" className={styles["cardBody"]}>
        {T.newGame.body}
      </p>
      <div className={styles["cardActions"]}>
        <button
          type="button"
          className={styles["secondary"]}
          data-testid="title-newgame-cancel"
          data-title-first=""
          onClick={() => store.back()}
        >
          {T.newGame.cancel}
        </button>
        <button
          type="button"
          className={styles["danger"]}
          data-testid="title-newgame-confirm"
          onClick={() => port.newGame()}
        >
          {T.newGame.confirm}
        </button>
      </div>
    </div>
  );
}

function Credits({ onBack }: { readonly onBack: () => void }): ReactElement {
  return (
    <div className={styles["credits"]}>
      <h2 className={styles["viewTitle"]}>{T.creditsBody.heading}</h2>
      {T.creditsBody.lines.map((line) => (
        <p key={line} className={styles["cardBody"]}>
          {line}
        </p>
      ))}
      <p className={styles["rights"]}>{T.creditsBody.rights}</p>
      <BackButton onClick={onBack} />
    </div>
  );
}

function Tip(): ReactElement {
  const tips = T.tips;
  const [index, setIndex] = useState(() => Math.floor(Math.random() * tips.length));
  useEffect(() => {
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % tips.length), TITLE_TIP_INTERVAL_S * 1000);
    return () => window.clearInterval(timer);
  }, [tips.length]);
  return (
    <p className={styles["tip"]} aria-live="off">
      <span className={styles["tipTag"]}>{T.tipLabel}</span>
      <span key={index} className={styles["tipText"]}>
        {tips[index]}
      </span>
    </p>
  );
}

function FullscreenButton(): ReactElement | null {
  const doc = typeof document === "undefined" ? null : document;
  const supported = doc?.fullscreenEnabled === true;
  const [full, setFull] = useState(() => doc?.fullscreenElement != null);
  useEffect(() => {
    if (doc === null) return;
    const sync = (): void => setFull(doc.fullscreenElement !== null);
    doc.addEventListener("fullscreenchange", sync);
    return () => doc.removeEventListener("fullscreenchange", sync);
  }, [doc]);
  if (!supported || doc === null) return null;
  return (
    <button
      type="button"
      className={styles["fullscreen"]}
      data-testid="title-fullscreen"
      aria-pressed={full}
      onClick={() => {
        if (doc.fullscreenElement !== null) void doc.exitFullscreen().catch(() => undefined);
        else void doc.documentElement.requestFullscreen().catch(() => undefined);
      }}
    >
      <Icon icon={full ? Minimize : Expand} size={20} />
      <span>{full ? T.exitFullscreen : T.fullscreen}</span>
    </button>
  );
}

/** The title's moon: a polished disc with a sweep of grime left on one side (the whole game in one picture). */
function MoonGlyph(): ReactElement {
  return (
    <svg className={styles["moon"]} viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="title-moon-fill" cx="36%" cy="30%" r="78%">
          <stop offset="0" stopColor="#fffaf0" />
          <stop offset="0.7" stopColor="#e6d9bd" />
          <stop offset="1" stopColor="#bfae8c" />
        </radialGradient>
        <linearGradient id="title-moon-grime" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0.52" stopColor="#5a4433" stopOpacity="0" />
          <stop offset="0.62" stopColor="#5a4433" stopOpacity="0.75" />
          <stop offset="1" stopColor="#3b2b1f" stopOpacity="0.9" />
        </linearGradient>
        <clipPath id="title-moon-clip">
          <circle cx="60" cy="60" r="56" />
        </clipPath>
      </defs>
      <g clipPath="url(#title-moon-clip)">
        <rect width="120" height="120" fill="url(#title-moon-fill)" />
        <g fill="#cfc2a6" opacity="0.6">
          <ellipse cx="40" cy="44" rx="12" ry="11" />
          <ellipse cx="76" cy="34" rx="7" ry="6.5" />
          <ellipse cx="80" cy="78" rx="14" ry="13" />
          <ellipse cx="36" cy="82" rx="6.5" ry="6" />
        </g>
        <rect width="120" height="120" fill="url(#title-moon-grime)" />
      </g>
      <circle cx="60" cy="60" r="56" fill="none" stroke="#fff3da" strokeOpacity="0.35" strokeWidth="1.5" />
    </svg>
  );
}
