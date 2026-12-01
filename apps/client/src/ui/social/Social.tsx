import { DockGroup } from "../components/ShiftActions";
// Co-op and social UI (M2-W10): the crew dock (Shift Roster, quick chat, ping), the Shift Roster panel (roles, appoint,
// Temp permissions, Incident Reports with Revert, Clean-up Orders, Brightside Service Calls, Loaner Kit), the quick chat
// panel and feed, and the vote-to-remove banner. Display only: every action calls a `SocialIntentPort` intent; the sim
// answers with events. A blocked action stays focusable (aria-disabled) and, when pressed, raises the refusal notice, so
// keyboard and gamepad players always get the reason. State is icon + text, never colour alone.

import { AnimatePresence, motion } from "motion/react";
import {
  Ban,
  Briefcase,
  ClipboardList,
  Crown,
  Flag,
  Hourglass,
  MessageSquare,
  Radio,
  ShieldCheck,
  Undo2,
  User,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { QUICK_CHAT_PHRASE_IDS, type ContractRole, type ModerationReasonCode } from "@moon-cleanup/shared";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { NoticeToast } from "../components/NoticeToast";
import { Icon, type IconComponent } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import {
  PERMISSION_KEYS,
  canSetPermissions,
  canVoteKick,
  deriveMemberActions,
  deriveOrderActions,
  loanerLines,
  nextModerationReason,
  phraseText,
  roleLabel,
  sortedMembers,
  type LoanerReadout,
  type RosterMember,
  type SocialRefusal,
} from "./social-model";
import { useSocialIntents } from "./social-intents";
import { CHAT_LINE_MS, useSocial, useSocialStore, voteLeftS } from "./social-store";
import styles from "./Social.module.css";

const S = STRINGS.social;
/** Attribute the module's gamepad `navigate` looks for to move focus inside the open social panel. */
import { SOCIAL_NAV_ATTR } from "../nav-attrs";
export { SOCIAL_NAV_ATTR };
const ARM_MS = 4000;

const ROLE_ICON: Record<ContractRole, IconComponent> = {
  holder: Crown,
  supervisor: ShieldCheck,
  staff: Briefcase,
  temp: Hourglass,
};

function useOpenFocus(ref: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, [ref]);
}

// ---- Dock -----------------------------------------------------------------------------------------------------------

const SocialDock = memo(function SocialDock(): ReactElement {
  const store = useSocialStore();
  const intents = useSocialIntents();
  const open = useSocial((state) => state.open);
  const chatOpen = useSocial((state) => state.chatOpen);
  const multiplayer = useSocial((state) => state.readout.multiplayer);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const id = window.setTimeout(() => setWait(store.pingWaitS(Date.now())), 250);
    return () => window.clearTimeout(id);
  }, [wait, store]);
  const ping = (): void => {
    if (store.tryPing(Date.now()) !== "ok") return;
    intents.ping();
    store.notify("ok", S.pingSent);
    setWait(store.pingWaitS(Date.now()));
  };
  return (
    <DockGroup className={styles["dock"]} data-testid="social-dock" role="group" aria-label={S.region}>
      <button
        type="button"
        className={`${styles["dockButton"]} ${open ? styles["dockButtonOn"] : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={formatString(S.openButtonLabel, { key: S.openKeyHint })}
        data-testid="social-open"
        onClick={() => store.toggleRoster()}
      >
        <Icon icon={Users} size={24} />
        <span>{S.openButton}</span>
        <kbd className={styles["key"]} aria-hidden="true">
          {S.openKeyHint}
        </kbd>
      </button>
      {multiplayer && (
        <>
          <button
            type="button"
            className={`${styles["dockButton"]} ${chatOpen ? styles["dockButtonOn"] : ""}`}
            aria-expanded={chatOpen}
            aria-haspopup="dialog"
            aria-label={S.chatButtonLabel}
            data-testid="social-chat-open"
            onClick={() => store.toggleChat()}
          >
            <Icon icon={MessageSquare} size={24} />
            <span>{S.chatButton}</span>
          </button>
          <button
            type="button"
            className={styles["dockButton"]}
            aria-disabled={wait > 0}
            aria-label={wait > 0 ? formatString(S.pingWait, { s: wait }) : S.pingButtonLabel}
            data-testid="social-ping"
            onClick={ping}
          >
            <Icon icon={Radio} size={24} />
            <span>{wait > 0 ? formatString(S.pingWait, { s: wait }) : S.pingButton}</span>
          </button>
        </>
      )}
    </DockGroup>
  );
});

// ---- Roster panel ---------------------------------------------------------------------------------------------------

type ArmedAction = "revert" | "kick" | "ban" | "report";

function MemberRow({
  member,
  reason,
}: {
  readonly member: RosterMember;
  readonly reason: ModerationReasonCode;
}): ReactElement {
  const store = useSocialStore();
  const intents = useSocialIntents();
  const readout = useSocial((state) => state.readout);
  const actions = useMemo(() => deriveMemberActions(readout, member), [readout, member]);
  const self = member.slot === readout.localSlot;
  // Every destructive action (revert, kick, ban, report) is a two-press confirm: the first press arms it for ARM_MS.
  const [armed, setArmed] = useState<ArmedAction | null>(null);
  useEffect(() => {
    if (armed === null) return undefined;
    const id = window.setTimeout(() => setArmed(null), ARM_MS);
    return () => window.clearTimeout(id);
  }, [armed]);
  const status = !member.connected ? S.offline : member.afk ? S.away : null;
  const confirm = (action: ArmedAction, refusal: SocialRefusal | null, send: () => void, sentText?: string): void => {
    if (refusal !== null) {
      store.notifyRefusal(refusal);
      return;
    }
    if (armed !== action) {
      setArmed(action);
      return;
    }
    setArmed(null);
    send();
    if (sentText !== undefined) store.notify("info", sentText);
  };
  const revert = (): void => confirm("revert", actions.revert.refusal, () => intents.incidentRevert(member.slot));
  const showRevert = readout.multiplayer && !self;
  const showModeration = readout.multiplayer && !self;
  const armedText = (action: ArmedAction, label: string): string =>
    armed === action ? formatString(S.confirmArmed, { action: label }) : label;
  return (
    <li
      className={styles["row"]}
      data-testid="social-member"
      data-self={self}
      data-away={status !== null}
      data-role={member.role}
    >
      <Icon icon={ROLE_ICON[member.role] ?? User} size={24} />
      <span className={styles["rowBody"]}>
        <span className={styles["rowName"]}>
          {member.name}
          {self ? ` (${S.you})` : ""}
        </span>
        <span className={styles["rowMeta"]}>
          {[roleLabel(member.role), formatString(S.tenure, { n: member.tenureLevel }), status]
            .filter(Boolean)
            .join(". ")}
        </span>
      </span>
      <span className={styles["actions"]}>
        {actions.appoint.map((option) => (
          <button
            key={option.role}
            type="button"
            className={styles["go"]}
            aria-label={option.label}
            data-testid={`social-appoint-${option.role}`}
            onClick={() => intents.appointRole(member.playerId, option.role)}
          >
            {option.role === "supervisor" ? S.appointSupervisor : S.appointStaff}
          </button>
        ))}
        {showRevert && (
          <button
            type="button"
            className={styles["go"]}
            aria-disabled={actions.revert.refusal !== null}
            aria-label={formatString(S.revertLabel, { name: member.name })}
            data-testid="social-revert"
            data-blocked={actions.revert.refusal !== null}
            data-armed={armed === "revert"}
            onClick={revert}
          >
            <Icon icon={Undo2} size={16} /> {armedText("revert", S.revertButton)}
          </button>
        )}
        {showModeration && actions.kick !== null && (
          <button
            type="button"
            className={styles["go"]}
            aria-disabled={actions.kick.refusal !== null}
            aria-label={formatString(S.kickLabel, { name: member.name })}
            data-testid="social-kick"
            data-blocked={actions.kick.refusal !== null}
            data-armed={armed === "kick"}
            onClick={() =>
              confirm(
                "kick",
                actions.kick?.refusal ?? null,
                () => intents.kickPlayer(member.playerId, reason),
                formatString(S.noticeKickSent, { name: member.name }),
              )
            }
          >
            <Icon icon={UserMinus} size={16} /> {armedText("kick", S.kickButton)}
          </button>
        )}
        {showModeration && actions.ban !== null && (
          <button
            type="button"
            className={styles["go"]}
            aria-disabled={actions.ban.refusal !== null}
            aria-label={formatString(actions.ban.limited ? S.ban24Label : S.banLabel, { name: member.name })}
            data-testid="social-ban"
            data-blocked={actions.ban.refusal !== null}
            data-armed={armed === "ban"}
            onClick={() =>
              confirm(
                "ban",
                actions.ban?.refusal ?? null,
                () => intents.banPlayer(member.playerId, reason),
                formatString(S.noticeBanSent, { name: member.name }),
              )
            }
          >
            <Icon icon={Ban} size={16} /> {armedText("ban", actions.ban.limited ? S.ban24Button : S.banButton)}
          </button>
        )}
        {showModeration && actions.report !== null && (
          <button
            type="button"
            className={styles["go"]}
            aria-label={formatString(S.reportLabel, { name: member.name })}
            data-testid="social-report"
            data-armed={armed === "report"}
            onClick={() =>
              confirm(
                "report",
                null,
                () => intents.reportPlayer(member.playerId, reason),
                formatString(S.noticeReportSent, { name: member.name }),
              )
            }
          >
            <Icon icon={Flag} size={16} /> {armedText("report", S.reportButton)}
          </button>
        )}
      </span>
    </li>
  );
}

function RosterPanel(): ReactElement {
  const store = useSocialStore();
  const intents = useSocialIntents();
  const readout = useSocial((state) => state.readout);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  useOpenFocus(ref);
  const members = useMemo(() => sortedMembers(readout.members), [readout.members]);
  const orders = useMemo(() => deriveOrderActions(readout), [readout]);
  const mayPermit = canSetPermissions(readout);
  const [reason, setReason] = useState<ModerationReasonCode>("griefing");
  const reasonText = S.moderationReasons[reason];
  // Report is open to every role, so the reason picker shows whenever someone else is on the shift.
  const showReason = readout.multiplayer && members.some((m) => m.slot !== readout.localSlot);
  const refuse = (code: SocialRefusal | null, act: () => void): void => {
    if (code !== null) store.notifyRefusal(code);
    else act();
  };
  const here = readout.here;
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="social-panel"
        {...{ [SOCIAL_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setRosterOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Users} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.title}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="social-close"
              onClick={() => store.setRosterOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          {!readout.multiplayer && <p className={styles["hint"]}>{S.soloNote}</p>}

          <h3 className={styles["heading"]}>{S.rosterHeading}</h3>
          <ul className={styles["list"]} aria-label={S.rosterHeading}>
            {members.map((member) => (
              <MemberRow key={member.playerId} member={member} reason={reason} />
            ))}
          </ul>
          {showReason && (
            <div className={styles["switchRow"]}>
              <span className={styles["hint"]}>{S.moderationHint}</span>
              <button
                type="button"
                className={styles["go"]}
                aria-label={formatString(S.reasonLabel, { reason: reasonText })}
                data-testid="social-reason"
                onClick={() => setReason(nextModerationReason(reason))}
              >
                {formatString(S.reasonButton, { reason: reasonText })}
              </button>
            </div>
          )}

          <h3 className={styles["heading"]}>{S.ordersHeading}</h3>
          <p className={styles["hint"]}>{S.ordersHint}</p>
          <div className={styles["row"]} data-testid="social-orders">
            <Icon icon={Flag} size={24} />
            <span className={styles["rowBody"]}>
              <span className={styles["rowName"]}>
                {here === null ? S.ordersNoPlot : formatString(S.ordersHere, { plot: here.label })}
              </span>
              <span className={styles["rowMeta"]}>
                {formatString(S.serviceCallsLeft, { n: readout.serviceCallsLeft })}
              </span>
            </span>
            <span className={styles["actions"]}>
              <button
                type="button"
                className={styles["go"]}
                aria-disabled={orders.flag.refusal !== null}
                data-blocked={orders.flag.refusal !== null}
                data-testid="social-flag"
                onClick={() =>
                  refuse(
                    orders.flag.refusal,
                    () => here !== null && intents.cleanupOrder(here.plotId, orders.flag.action),
                  )
                }
              >
                {orders.flag.action === "flag" ? S.flagButton : S.unflagButton}
              </button>
              <button
                type="button"
                className={styles["go"]}
                aria-disabled={orders.serviceCall.refusal !== null}
                aria-label={orders.serviceCall.label}
                data-blocked={orders.serviceCall.refusal !== null}
                data-testid="social-service-call"
                onClick={() =>
                  refuse(orders.serviceCall.refusal, () => here !== null && intents.serviceCall(here.plotId))
                }
              >
                {S.serviceCallButton}
              </button>
            </span>
          </div>
          {readout.flagged.length === 0 ? (
            <p className={styles["empty"]}>{S.ordersNone}</p>
          ) : (
            <ul className={styles["list"]} aria-label={S.ordersHeading}>
              {readout.flagged.map((plot) => (
                <li key={plot.plotId} className={styles["row"]} data-testid="social-flagged">
                  <Icon icon={ClipboardList} size={24} />
                  <span className={styles["rowBody"]}>
                    <span className={styles["rowName"]}>{formatString(S.flaggedRow, { plot: plot.label })}</span>
                    <span className={styles["rowMeta"]}>
                      {plot.serviceProgress01 > 0
                        ? formatString(S.flaggedProgress, { pct: Math.round(plot.serviceProgress01 * 100) })
                        : S.flaggedWaiting}
                    </span>
                  </span>
                  <span className={styles["bar"]} aria-hidden="true">
                    <span className={styles["barFill"]} style={{ transform: `scaleX(${plot.serviceProgress01})` }} />
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h3 className={styles["heading"]}>{S.permissionsHeading}</h3>
          <p className={styles["hint"]}>{mayPermit ? S.permissionsHint : S.permissionsReadOnly}</p>
          {PERMISSION_KEYS.map((key) => (
            <div key={key} className={styles["switchRow"]}>
              <span>{S.permissionLabels[key]}</span>
              <button
                type="button"
                role="switch"
                className={styles["switch"]}
                aria-checked={readout.permissions[key]}
                aria-disabled={!mayPermit}
                aria-label={S.permissionLabels[key]}
                data-testid={`social-perm-${key}`}
                onClick={() =>
                  refuse(mayPermit ? null : "role_blocked", () =>
                    intents.setPermissions({ ...readout.permissions, [key]: !readout.permissions[key] }),
                  )
                }
              >
                {readout.permissions[key] ? S.on : S.off}
              </button>
            </div>
          ))}

          <h3 className={styles["heading"]}>{S.incidentsHeading}</h3>
          {readout.incidents.length === 0 ? (
            <p className={styles["empty"]}>{S.incidentsEmpty}</p>
          ) : (
            <ul className={styles["list"]} aria-label={S.incidentsHeading}>
              {readout.incidents.map((incident) => (
                <li key={incident.reportId} className={styles["row"]} data-testid="social-incident">
                  <Icon icon={ClipboardList} size={24} />
                  <span className={styles["rowName"]}>
                    {formatString(S.incidentRow, { name: incident.authorName, n: incident.structuresReverted })}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {readout.loaner !== null && <LoanerCard loaner={readout.loaner} />}
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

function LoanerCard({ loaner }: { readonly loaner: LoanerReadout }): ReactElement {
  const lines = loanerLines(loaner);
  return (
    <>
      <h3 className={styles["heading"]}>{S.loanerHeading}</h3>
      <div className={styles["row"]} data-testid="social-loaner">
        <Icon icon={Briefcase} size={24} />
        <span className={styles["rowBody"]}>
          <span className={styles["rowName"]}>{lines.tools}</span>
          <span className={styles["rowMeta"]}>{lines.vehicle}</span>
          <span className={styles["rowMeta"]}>{lines.spent}</span>
          <span className={styles["rowMeta"]}>{S.loanerNote}</span>
        </span>
      </div>
    </>
  );
}

// ---- Quick chat -----------------------------------------------------------------------------------------------------

function ChatPanel(): ReactElement {
  const store = useSocialStore();
  const intents = useSocialIntents();
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  useOpenFocus(ref);
  const say = (phraseId: (typeof QUICK_CHAT_PHRASE_IDS)[number]): void => {
    if (store.tryChat(phraseId, Date.now()) !== "ok") return;
    intents.quickChat(phraseId);
    store.setChatOpen(false);
  };
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="social-chat-panel"
        {...{ [SOCIAL_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setChatOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={MessageSquare} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.chatHeading}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.chatClose} (${S.closeHint})`}
              onClick={() => store.setChatOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <ul className={styles["chatGrid"]} aria-label={S.chatHeading}>
            {QUICK_CHAT_PHRASE_IDS.map((id) => (
              <li key={id}>
                <button type="button" className={styles["phrase"]} data-testid="social-phrase" onClick={() => say(id)}>
                  {phraseText(id)}
                </button>
              </li>
            ))}
          </ul>
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Recent quick chat lines (a live region, so it doubles as the caption for chat). Lines expire after the bubble lifetime. */
function ChatFeed(): ReactElement {
  const chat = useSocial((state) => state.chat);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (chat.length === 0) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [chat]);
  const live = chat.filter((line) => now - line.atMs < CHAT_LINE_MS + 1000);
  return (
    <div
      className={styles["feed"]}
      role="log"
      aria-live="polite"
      aria-label={S.chatFeedLabel}
      data-testid="social-feed"
    >
      {live.map((line) => (
        <div key={line.seq} className={styles["feedLine"]}>
          <span className={styles["feedName"]}>{line.name}</span>
          {`: ${line.text}`}
        </div>
      ))}
    </div>
  );
}

// ---- Vote to remove -------------------------------------------------------------------------------------------------

function VoteBanner(): ReactElement | null {
  const intents = useSocialIntents();
  const vote = useSocial((state) => state.vote);
  const readout = useSocial((state) => state.readout);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (vote === null) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [vote]);
  if (vote === null) return null;
  const target = readout.members.find((member) => member.playerId === vote.targetPlayerId);
  const mayVote = canVoteKick(readout) && vote.targetPlayerId !== readout.localPlayerId;
  return (
    <div className={styles["vote"]} role="alert" data-testid="social-vote">
      <DotLight />
      <span className={styles["rowBody"]}>
        <span className={styles["rowName"]}>
          {formatString(S.voteHeading, { name: target?.name ?? S.chatSomeone })}
        </span>
        <span className={styles["rowMeta"]}>
          {formatString(S.voteTally, { yes: vote.yes, needed: vote.needed })}.{" "}
          {formatString(S.voteLeft, { s: voteLeftS(vote, now) })}
        </span>
      </span>
      {mayVote && (
        <span className={styles["actions"]}>
          <button
            type="button"
            className={styles["go"]}
            data-testid="social-vote-yes"
            style={{ pointerEvents: "auto" }}
            onClick={() => intents.voteKick(vote.targetPlayerId, true)}
          >
            {S.voteYes}
          </button>
          <button
            type="button"
            className={styles["go"]}
            data-testid="social-vote-no"
            style={{ pointerEvents: "auto" }}
            onClick={() => intents.voteKick(vote.targetPlayerId, false)}
          >
            {S.voteNo}
          </button>
        </span>
      )}
    </div>
  );
}

/** Mounted by UiRoot while a shift is playable. Panels hide (not notices or the feed) while a menu is open. */
export const SocialLayer = memo(function SocialLayer(): ReactElement {
  const open = useSocial((state) => state.open);
  const chatOpen = useSocial((state) => state.chatOpen);
  const notice = useSocial((state) => state.notice);
  const multiplayer = useSocial((state) => state.readout.multiplayer);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  return (
    <>
      {!menuOpen && <SocialDock />}
      <AnimatePresence>{open && !menuOpen && <RosterPanel key="roster" />}</AnimatePresence>
      <AnimatePresence>{chatOpen && !menuOpen && multiplayer && <ChatPanel key="chat" />}</AnimatePresence>
      {multiplayer && <ChatFeed />}
      <VoteBanner />
      <NoticeToast notice={notice} slot={0} testId="social-notice" />
    </>
  );
});
