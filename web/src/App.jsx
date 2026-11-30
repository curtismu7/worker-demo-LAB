import { useCallback, useEffect, useRef, useState } from "react";
import FlowDiagram from "./FlowDiagram.jsx";
import ChannelFrame from "./ChannelFrame.jsx";
import TokenPanel from "./TokenPanel.jsx";
import { getArm, getChannels, getCustomer, getInfo, getPersonas, getRun, getScenarios, kill, resetServer, resolveRun, setArm, startRun } from "./api.js";
import TopMenu, { applyFontSize } from "./top-menu/TopMenu.jsx";
import TalkTrackDialog from "./talk-track/TalkTrackDialog.jsx";
import talkMd from "../../docs/talk-track.md?raw";
import ShelfLink from "./components/ShelfLink.jsx";
import VerifyMark from "./components/VerifyMark.jsx";
import GatewayTrace from "./gateway-trace/GatewayTrace.jsx";
import RunObs from "./RunObs.jsx";
import ModeModal from "./mode-modal/ModeModal.jsx";
// Opened from Customer Agent LAB (UC38 and UC45 route here): strip at the top of main + header Back only; nothing is preselected.
import ReturnLink from "./return-link/ReturnLink.jsx";

const SPEEDS = [0.5, 1, 2, 4];
const LANES = { attended: "Attended", delegated: "Delegated (agent to agent)", unattended: "Unattended" };
const OUTCOME_TEXT = { allow: "Allowed", deny: "Denied", hold: "Held for approval", error: "Error" };
const STATUS_TEXT = { parked: "waiting for a person", done: "done", failed: "failed", denied: "approval denied", expired: "stopped waiting", cancelled: "cancelled by kill switch", running: "running" };
// "What Privilege did" (Rule 25): one exchange per call the server made to the Privilege demo's door, in the order they happened.
const MOCK_BASIS = "Simulated: this app's in-process copy of the Privilege demo's policy table decided each call, so these decisions are what it computed. It reports the check that decided (the token, then the policy), not every rule inside its table. Real mode shows the actual door.";
export function exchangesOf(steps) {
  const list = [];
  for (const s of steps) {
    if (s.trace) list.push({ title: `Agent calls ${s.tool}`, trace: s.trace });
    if (s.refused?.trace) list.push({ title: `${s.refused.by} tries to ${s.refused.decision}: refused`, trace: s.refused.trace });
    if (s.noReply?.trace) list.push({ title: `${s.noReply.by} tries to ${s.noReply.decision}: no reply from the Privilege demo`, trace: s.noReply.trace });
    if (s.approvalCall?.trace) list.push({ title: `${s.approvalCall.by} ${s.approvalCall.decision === "approve" ? "approves" : "denies"} the held call`, trace: s.approvalCall.trace });
  }
  return list.map((e, n) => ({ ...e, step: n + 1, status: e.trace.response?.status ?? null }));
}

// The Real-or-mock modal's lines (replaces the old simulation banner). Hosted only changes the opening word; REAL says whose token is real and what stays mocked. mode={null} until /api/info answers (or if it fails).
export const MODE_LINES = {
  mock: (hosted) => `${hosted ? "Hosted and simulated" : "Simulated"}: GitHub, CloudWatch, the knowledge base and the backlog are mocks, and a mock table inside this app that mirrors the Privilege demo makes every policy decision. Tokens are mock-issued and unsigned, and your runs are private to this browser session.`,
  real: "After you sign in with PingFederate (pi.flow), runs use that real token (the unattended lane gets a client_credentials token) and every call goes to the local Privilege demo's door for its policy decision. Before you sign in, and for the approver, tokens come from the demo's stub issuer. GitHub, CloudWatch, the knowledge base and the backlog are still mocks.",
};

const THEME_KEY = "wkd.theme";
const THEMES = ["auto", "light", "dark"];
function initialTheme() {
  try { const t = localStorage.getItem(THEME_KEY); if (THEMES.includes(t)) return t; } catch { /* storage blocked */ }
  return "auto";
}
const FONT_KEY = "wkd.font";
function initialFontStep() {
  try { const f = localStorage.getItem(FONT_KEY); return ["S", "M", "L"].includes(f) ? f : "M"; } catch { return "M"; }
}

export default function App() {
  const [scenarios, setScenarios] = useState([]);
  const [talkOpen, setTalkOpen] = useState(false);
  const talkSteps = (() => {
    const steps = []; let n = 0;
    for (const line of talkMd.split("\n")) {
      const m = line.match(/^\d+\.\s+(?:"(.+?)"|\*\*(.+?)\.\*\*\s*(.*))$/);
      if (m) { n += 1; steps.push({ id: `s${n}`, title: (m[1] || m[2]).slice(0, 60), say: m[1] || m[3] }); }
    }
    return steps.length ? steps : [{ id: "s1", title: "Talk track", say: talkMd.slice(0, 600) }];
  })();
  const [theme, setTheme] = useState(initialTheme);
  const [fontStep, setFontStep] = useState(initialFontStep);
  const [infoVersion, setInfoVersion] = useState(null);

  useEffect(() => { if (theme === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme; }, [theme]);

  const pickTheme = (next) => {
    try { if (next === "auto") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, next); } catch { /* not remembered */ }
    setTheme(next);
  };
  useEffect(() => {
    applyFontSize(fontStep);
    try { localStorage.setItem(FONT_KEY, fontStep); } catch { /* not remembered */ }
  }, [fontStep]);
  const [personas, setPersonas] = useState([]);
  const [scenarioId, setScenarioId] = useState("");
  const [persona, setPersona] = useState("");
  const [run, setRun] = useState(null);
  const [shown, setShown] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [approver, setApprover] = useState("");
  const [channels, setChannels] = useState([]);
  const [channelId, setChannelId] = useState("");
  const [customer, setCustomer] = useState({ brand: { name: "Worker agent demo" }, vocabulary: { person: "Person", agent: "Agent" } });
  const [presenter, setPresenter] = useState(false);
  const [info, setInfo] = useState({ mode: "local", hosted: false });
  const [infoKnown, setInfoKnown] = useState(false); // the modal gets mode={null} until /api/info answers: the default above must never flash REAL
  const changeMode = async (source) => {
    try {
      const res = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source }) });
      if (res.ok) { const j = await res.json(); setInfo((i) => ({ ...i, mode: j.source === "real" ? "local" : "mock", source: j.source })); refreshReal(); }
    } catch { /* the note stays as it was */ }
  };
  // Real sign-in: a real PingFederate pi.flow login. The verified subject is shown; runs use the real token.
  const [realAuth, setRealAuth] = useState({ checked: false, available: null, subject: null, problem: "" });
  const refreshReal = useCallback(() => {
    fetch("/api/auth/real/config").then((r) => r.json()).then((j) => setRealAuth((a) => ({ ...a, checked: true, available: j.available === true }))).catch(() => setRealAuth((a) => ({ ...a, checked: true, available: false })));
  }, []);
  useEffect(() => { refreshReal(); }, [refreshReal]);
  const realSignIn = async (username, password) => {
    setRealAuth((a) => ({ ...a, problem: "" }));
    const start = await fetch("/api/auth/real/start", { method: "POST" });
    if (!start.ok) { const j = await start.json().catch(() => ({})); setRealAuth((a) => ({ ...a, problem: j.message || `HTTP ${start.status}` })); return; }
    const done = await fetch("/api/auth/real/credentials", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
    const j = await done.json().catch(() => ({}));
    if (!done.ok) { setRealAuth((a) => ({ ...a, problem: j.message || `HTTP ${done.status}` })); return; }
    setRealAuth((a) => ({ ...a, subject: j.subject, problem: "" }));
  };
  const [arm, setArmState] = useState({ armed: false, expiresAt: null });
  const timer = useRef(null);

  useEffect(() => {
    Promise.all([getScenarios(), getPersonas()]).then(([s, p]) => {
      setScenarios(s.scenarios); setPersonas(p.personas); setApprover(p.personas.includes("priya") ? "priya" : p.personas[0] ?? "");
      setScenarioId(s.scenarios[0]?.id ?? ""); setPersona(p.personas.includes(s.scenarios[0]?.persona) ? s.scenarios[0].persona : p.personas[0] ?? "");
    }).catch((e) => setError(e.message));
    getArm().then(setArmState).catch(() => {});
    getInfo().then((i) => { if (i?.mode) { setInfo(i); setInfoKnown(true); } setInfoVersion(i?.version || null); }).catch(() => {});
    Promise.all([getChannels(), getCustomer()]).then(([c, cu]) => { setChannels(Array.isArray(c?.channels) ? c.channels : []); if (cu?.brand?.name) setCustomer(cu); setChannelId(cu?.defaultChannel ?? ""); }).catch(() => {});
    return () => clearTimeout(timer.current);
  }, []);

  const steps = run?.steps ?? [];
  const play = (total, from = 0) => {
    clearTimeout(timer.current);
    setShown(from);
    const tick = (n) => { if (n >= total) return; timer.current = setTimeout(() => { setShown(n + 1); tick(n + 1); }, 900 / speed); };
    tick(from);
  };

  async function onRun() {
    setBusy(true); setError(""); clearTimeout(timer.current); setShown(0);
    try { const r = await startRun(scenarioId, needsArm ? undefined : persona); setRun(r); play(r.steps.length); } catch (e) { setError(e.message); setRun(null); } finally { setBusy(false); }
  }
  async function onResolve(decision) {
    const before = run.steps.length;
    setBusy(true); setError("");
    try { const r = await resolveRun(run.id, decision, approver); setRun(r); play(r.steps.length, before); } catch (e) {
      setError(e.message);
      getRun(run.id).then((r) => setRun(r)).catch(() => {}); // the refused attempt is in the run's trace
    } finally { setBusy(false); }
  }
  async function onKill() {
    setError("");
    try {
      setArmState(await kill());
      if (run) { clearTimeout(timer.current); const r = await getRun(run.id); setRun(r); setShown(r.steps.length); }
    } catch (e) { setError(e.message); }
  }
  const onSimulate = () => run && play(run.steps.length);
  const onReset = () => { resetServer().catch(() => {}); clearTimeout(timer.current); setRun(null); setShown(0); setError(""); setResetKey((k) => k + 1); };
  const sc = scenarios.find((s) => s.id === scenarioId);
  // Each scenario is written for one person; switching scenario signs in as them (still changeable).
  function onScenario(id) {
    setScenarioId(id);
    const s = scenarios.find((x) => x.id === id);
    if (s?.persona && personas.includes(s.persona)) setPersona(s.persona);
  }
  const channel = channels.find((c) => c.id === channelId) ?? channels[0];
  const needsArm = sc?.lane === "unattended";
  const onArm = () => setArm(!arm.armed).then(setArmState).catch((e) => setError(e.message));
  // One primary button per view state (UI patterns section 9): the Real sign-in, then a parked approval, else Run.
  const needsSignIn = info.source === "real" && realAuth.checked && realAuth.available && !realAuth.subject;
  const awaitingDecision = run?.status === "parked" && shown >= steps.length;
  const primaryView = needsSignIn ? "signin" : awaitingDecision ? "decide" : "run";

  return (
    <>
      <header className="shell-bar">
        <span className="shell-brand">
          <span className="shell-logo" aria-hidden="true">WA</span>
          <h1>{customer.brand.name}</h1>
          <span className={`shell-badge${info.mode === "mock" ? "" : " shell-badge--real"}`} data-testid="mode-badge">{info.mode === "mock" ? "Mock" : "Real"}</span>
        </span>
        <nav className="shell-nav" aria-label="Pages">
          <a href="#main" aria-current="page">Worker agent</a>
        </nav>
        <TopMenu
          mode={{ value: info.mode === "mock" ? "mock" : "real", onChange: changeMode, realAvailable: info.realAvailable !== false, realHint: "Real needs the Privilege demo's MCP door (PEP_URL) and its stub issuer (MINT_URL). Set them in the shared settings file." }}
          theme={{ value: theme, onChange: pickTheme }}
          fontSize={{ value: fontStep, onChange: setFontStep }}
          present={{ active: presenter, onToggle: () => setPresenter((p) => !p), label: "Presenter (P)" }}
          talkTrack={{ active: talkOpen, onToggle: () => setTalkOpen((v) => !v) }}
          help={{ href: "https://github.com/curtismu7/worker-demo-LAB#readme" }}
          version={infoVersion}
          onReset={onReset}
          showSignIn={info.source === "real" && realAuth.checked && realAuth.available && !realAuth.subject}
          signedIn={{ subject: info.source === "real" ? realAuth.subject : null, onSignIn: () => document.getElementById("real-signin-h")?.scrollIntoView({ behavior: "smooth", block: "start" }), onSignOut: () => setRealAuth((a) => ({ ...a, subject: null })) }}
        >
          <ReturnLink app="worker-demo" variant="header" />
          <ShelfLink />
          <VerifyMark id="worker-demo" />
        </TopMenu>
      </header>
    <main id="main" className={`page${presenter ? " presenter" : ""}`}>
      <ReturnLink app="worker-demo" />
      {info.source === "real" && realAuth.checked && realAuth.available && !realAuth.subject && (
        <section className="card" aria-labelledby="real-signin-h">
          <h2 id="real-signin-h">Sign in with PingFederate</h2>
          <p className="muted">A real pi.flow login runs server-side; the verified token is used for every run in Real mode. The password is never stored.</p>
          <form onSubmit={(e) => { e.preventDefault(); realSignIn(e.target.username.value, e.target.password.value); }} aria-label="Real sign-in">
            <label className="inline">Username<input name="username" type="text" autoComplete="username" required maxLength={256} /></label>
            <label className="inline">Password<input name="password" type="password" autoComplete="current-password" required maxLength={1024} /></label>
            <button type="submit" className={primaryView === "signin" ? "primary" : ""}>Sign in</button>
          </form>
          {realAuth.problem && <p role="alert" className="problems">{realAuth.problem}</p>}
        </section>
      )}
      {info.source === "real" && realAuth.subject && (
        <p className="banner" role="status">Signed in as <strong>{realAuth.subject}</strong> (verified against the PingFederate JWKS at sign-in). Runs use this real token.</p>
      )}
      <p className="lede">An agent acts for a signed-in person. Every tool call it makes goes through the Privilege policy enforcement point, which allows it, denies it, or holds it for a human. <strong>Always simulated:</strong> GitHub, CloudWatch, the knowledge base and the backlog (in Mock mode the policy decisions and tokens are too).</p>

      <section className="controls" aria-label="Run controls">
        <label>Scenario
          <select value={scenarioId} onChange={(e) => onScenario(e.target.value)}>
            {Object.entries(LANES).map(([lane, name]) => (
              <optgroup key={lane} label={name}>{scenarios.filter((s) => s.lane === lane).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</optgroup>
            ))}
          </select>
        </label>
        <label>Signed in as
          <select value={needsArm ? "" : persona} disabled={needsArm} onChange={(e) => setPersona(e.target.value)}>{needsArm ? <option value="">nobody (the agent runs alone)</option> : personas.map((p) => <option key={p}>{p}</option>)}</select>
        </label>
        <label>Channel
          <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label>Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>{SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}</select>
        </label>
        <button className={primaryView === "run" ? "primary" : ""} onClick={onRun} disabled={busy || !scenarioId || (!needsArm && !persona) || (needsArm && !arm.armed)}>{busy ? "Running…" : "Run"}</button>
        <button onClick={onSimulate} disabled={!run}>Simulate again</button>
        <button onClick={onReset}>Reset</button>
        <label className="shell-theme">Theme
          <select value={theme} onChange={(e) => pickTheme(e.target.value)}>
            {THEMES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <button aria-pressed={presenter} onClick={() => setPresenter((p) => !p)}>Presenter</button>
        <button className="danger" onClick={onKill}>Kill switch</button>
      </section>
      {sc && <p className="blurb">{sc.blurb}</p>}
      {needsArm
        ? <p className="channel-how">Triggered by a schedule: {sc?.prompt} No person, no channel.</p>
        : <ChannelFrame channel={channel} prompt={sc?.prompt} person={run?.claims?.sub ?? persona} />}
      {presenter && sc?.talk?.length > 0 && (
        <aside className="talk" aria-label="Talk track">
          <h2>Talk track</h2>
          <ul>{sc.talk.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </aside>
      )}
      {needsArm && (
        <p className="arm">
          <button role="switch" aria-checked={arm.armed} onClick={onArm}>{arm.armed ? "Armed" : "Disarmed"}</button>{" "}
          {arm.armed ? `Unattended runs may fire until ${new Date(arm.expiresAt).toLocaleTimeString()} (one hour).` : "Unattended runs are off. Arm them to let the schedule fire without a person."}
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      <FlowDiagram key={run?.scenario ?? "none"} run={run} steps={steps} shown={shown} resetKey={resetKey} />

      {run && (
        <section aria-label="Run trace">
          <h2><span className="step-num" aria-hidden="true">1</span>Trace <span className={`status status-${run.status}`}>{STATUS_TEXT[run.status] ?? run.status}</span></h2>
          <p className="claims">{run.unattended ? "Unattended: no person in the session. " : ""}Token: <code>sub={run.claims?.sub}</code> <code>act={run.claims?.act ?? "none"}</code> <code>groups={(run.claims?.groups ?? []).join(",") || "none"}</code></p>
          {run.status === "parked" && shown >= steps.length && (
            <div className="approval" role="group" aria-label="Approval needed">
              <p><strong>A person has to decide.</strong> The run is parked on <code>{steps.at(-1)?.tool}</code>. Approvers: {(steps.at(-1)?.approvers ?? []).join(", ") || "unknown"}. Nobody can approve their own call.</p>
              <label>Decide as
                <select value={approver} onChange={(e) => setApprover(e.target.value)}>{personas.map((p) => <option key={p}>{p}</option>)}</select>
              </label>
              <button className={primaryView === "decide" ? "primary" : ""} disabled={busy} onClick={() => onResolve("approve")}>Approve</button>
              <button disabled={busy} onClick={() => onResolve("deny")}>Deny</button>
              <button disabled={busy} onClick={() => onResolve("expire")}>Stop waiting</button>
            </div>
          )}
          <ol className="steps">
            {steps.slice(0, shown).map((s, i) => (
              <li key={i} className={`step step-${s.outcome}`}>
                <strong>{s.ranOnApproval ? "Ran on approval: " : ""}{OUTCOME_TEXT[s.outcome]}</strong> <code>{s.tool}</code>{s.agent && <span className="agent"> by {s.agent}{s.scope ? ` (${s.scope})` : ""}</span>}
                <span className="note">{s.note}</span>
                {(s.rule || s.reason) && <span className="why">{s.rule}{s.reason ? `: ${s.reason}` : ""}</span>}
                {s.approvalId && <span className="why">Approval {s.approvalId} waiting on {(s.approvers ?? []).join(", ")}</span>}
                {s.resolution && <span className="why">{s.resolution.decision === "approve" ? "Approved" : "Denied"} by {s.resolution.by}.</span>}
                {!s.asDesigned && <span className="why surprise">Not what the scenario expected ({s.expected}).</span>}
              </li>
            ))}
          </ol>
          <GatewayTrace exchanges={exchangesOf(steps.slice(0, shown))} source={info.mode === "mock" ? "mock" : "real"} basisNote={info.mode === "mock" ? MOCK_BASIS : undefined} />
          {shown >= steps.length && <RunObs source={info.mode === "mock" ? "mock" : "real"} runId={run.id} stamp={`${run.status}|${steps.length}|${steps.at(-1)?.noReply ? "no-reply" : ""}|${steps.at(-1)?.refused ? "refused" : ""}`} />}
        </section>
      )}
      {run && <TokenPanel tokens={run.tokens} mock={info.mode === "mock"} />}
      <TalkTrackDialog isOpen={talkOpen} onClose={() => setTalkOpen(false)} talk={talkSteps} />

    </main>
    <ModeModal key="mode-modal" mode={!infoKnown ? null : info.mode === "mock" ? "mock" : "real"} lines={{ mock: MODE_LINES.mock(info.hosted === true), real: MODE_LINES.real }} storageKey="wkd-mode" />
    </>
  );
}
