// Carryall Convoy controls (Program console, Field tab): record, finish, clear and run / stop buttons for the Carryall the
// player drives (vehicle id -1: the sim resolves it), with a status line from the latest `convoy.*` event and the routes
// on file. Display only: each button raises a progression intent; refusals (`not_driving`, `route_too_short`, `no_route`,
// `busy`) come back as Program notices. State is icon + text, never colour alone.

import { Circle, Pause, Play, Square, Trash2, Truck } from "lucide-react";
import type { ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { formatString, STRINGS } from "../strings";
import { useProgressionIntents } from "./progression-intents";
import { useProgression } from "./progression-store";
import meta from "../meta/Meta.module.css";

const F = STRINGS.progression.field;

export function ConvoySection(): ReactElement {
  const intents = useProgressionIntents();
  const status = useProgression((s) => s.convoy);
  const routes = useProgression((s) => s.readout.state.convoyRoutes);
  const running = routes.some((r) => r.running) || status.kind === "running";
  const recording = status.kind === "recording";
  const statusText =
    status.kind === "recording"
      ? F.convoyStatusRecording
      : status.kind === "recorded"
        ? formatString(F.convoyStatusRecorded, { points: status.points, len: status.lengthM })
        : status.kind === "cleared"
          ? F.convoyStatusCleared
          : status.kind === "stopped"
            ? F.convoyStatusStopped
            : running
              ? F.convoyStatusRunning
              : F.convoyStatusIdle;
  return (
    <>
      <h3 className={meta["heading"]}>{F.convoy}</h3>
      <p className={meta["hint"]}>{F.convoyIntro}</p>
      <p
        className={meta["rowMeta"]}
        role="status"
        aria-live="polite"
        data-testid="convoy-status"
        data-state={status.kind}
      >
        <Icon icon={Truck} size={16} /> {statusText} {formatString(F.convoyRoutes, { n: routes.length })}
      </p>
      <div className={meta["renewalRow"]} role="group" aria-label={F.convoy}>
        <button
          type="button"
          className={meta["go"]}
          aria-disabled={recording}
          data-blocked={recording}
          aria-label={F.convoyRecordLabel}
          data-testid="convoy-record"
          onClick={() => (recording ? undefined : intents.convoyRecord("start"))}
        >
          <Icon icon={Circle} size={16} /> {F.convoyRecord}
        </button>
        <button
          type="button"
          className={meta["go"]}
          aria-disabled={!recording}
          data-blocked={!recording}
          aria-label={F.convoyFinishLabel}
          data-testid="convoy-finish"
          onClick={() => (recording ? intents.convoyRecord("finish") : undefined)}
        >
          <Icon icon={Square} size={16} /> {F.convoyFinish}
        </button>
        <button
          type="button"
          className={meta["cancel"]}
          aria-label={F.convoyClearLabel}
          data-testid="convoy-clear"
          onClick={() => intents.convoyRecord("clear")}
        >
          <Icon icon={Trash2} size={16} /> {F.convoyClear}
        </button>
        <button
          type="button"
          className={meta["go"]}
          aria-label={running ? F.convoyStopLabel : F.convoyRunLabel}
          data-testid="convoy-run"
          onClick={() => intents.convoyRun(!running)}
        >
          <Icon icon={running ? Pause : Play} size={16} /> {running ? F.convoyStop : F.convoyRun}
        </button>
      </div>
    </>
  );
}
