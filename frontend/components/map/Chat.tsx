"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Mark } from "@/components/brand/Mark";
import { StatusMark } from "@/components/ui/Status";
import ui from "@/components/ui/ui.module.css";
import { subjectById, topicById } from "@shared/data";
import { gsap, prefersReducedMotion, useGSAP } from "@/lib/gsap";
import { awaitingReport, shortDate, STATUS_LABEL, statusOf } from "@shared/graph";
import { aboutMinutes } from "@shared/helper";
import { tidy } from "@shared/parse";
import { instructions } from "@shared/data/instructions";
import { buildPrompt, chatGptUrl, claudeUrl, generalPrompt } from "@shared/prompt";
import { useStore } from "@/lib/store";
import { backAt, basicReason } from "@/lib/usage";
import { MESSAGE_MAX, type Card, type ChatMessage, type ExperienceKind, type Outcome, type Proposal } from "@shared/types";
import { PromptView } from "./Rail";
import { Dropdown } from "@/components/ui/Dropdown";
import styles from "./chat.module.css";
import type { Helper } from "./useHelper";

const OUTCOMES: { value: Outcome; label: string; status: "done" | "learning" | "stuck" }[] = [
  { value: "got", label: "Got it", status: "done" },
  { value: "partly", label: "Partly", status: "learning" },
  { value: "stuck", label: "Stuck", status: "stuck" },
];

const KINDS: { value: ExperienceKind; label: string }[] = [
  { value: "easy", label: "Felt easy" },
  { value: "hard", label: "Was hard" },
  { value: "clicked", label: "Made it click" },
];

/** The helper, in the map's side panel: a study diary that answers back. */
export function Chat({ helper, onOpen }: { helper: Helper; onOpen: (id: string) => void }) {
  const [text, setText] = useState("");
  // Live mode: why typed messages are being read by the rules right now, if they are.
  const { usage } = useStore();
  const basic = usage ? basicReason(usage) : null;
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLOListElement>(null);
  const count = helper.messages.length;

  // Keep the newest at the bottom in view: jump there on open, glide for each new entry.
  const first = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: first.current || prefersReducedMotion() ? "auto" : "smooth" });
    first.current = false;
  }, [count, helper.thinking]);

  // Each new entry settles in.
  const seen = useRef(count);
  useGSAP(
    () => {
      if (count > seen.current && !prefersReducedMotion()) {
        gsap.from(thread.current!.lastElementChild, { y: 10, opacity: 0, duration: 0.35, ease: "power3.out", clearProps: "all" });
      }
      seen.current = count;
    },
    { scope: thread, dependencies: [count] },
  );

  const send = () => {
    if (!text.trim() || helper.thinking) return;
    const sent = text;
    setText("");
    // A message that didn't get through comes back into the box (unless something new was
    // typed meanwhile): losing what the student wrote is worse than any error message.
    void helper.say(sent).then((ok) => {
      if (!ok) setText((now) => (now === "" ? sent : now));
    });
  };
  // Shown only near the limit: a counter from the first letter would be noise.
  const left = MESSAGE_MAX - text.length;

  return (
    <div className={styles.chat}>
      <HowDidItGo helper={helper} />
      <div ref={scroller} className={styles.scroll}>
        <ol ref={thread} className={styles.thread} aria-live="polite">
          {helper.more && (
            <li className={styles.item}>
              {/* A button, not load-on-scroll: it is predictable, works by keyboard, and
                  never moves the thread under the student's eyes while they read. */}
              <button type="button" className={styles.older} onClick={helper.loadOlder}>
                Show earlier messages
              </button>
            </li>
          )}
          {count === 0 && (
            <li className={styles.item}>
              <Entry role="helper" at={null}>
                <p className={styles.text}>{helper.hello.text}</p>
                <Cards cards={helper.hello.cards} message={null} helper={helper} onOpen={onOpen} latest />
                <Suggestions helper={helper} />
              </Entry>
            </li>
          )}
          {helper.messages.map((m, i) => {
            const day = m.at.slice(0, 10);
            const newDay = i === 0 || helper.messages[i - 1].at.slice(0, 10) !== day;
            return (
              <li key={m.id} className={styles.item}>
                {newDay && <p className={styles.day}>{shortDate(m.at)}</p>}
                <Entry role={m.role} at={m.at}>
                  <p className={styles.text}>{m.text}</p>
                  <Cards cards={m.cards} message={m} helper={helper} onOpen={onOpen} latest={i === helper.messages.length - 1} />
                  {i === helper.messages.length - 1 && m.role === "helper" && <Suggestions helper={helper} />}
                </Entry>
              </li>
            );
          })}
          {helper.thinking && (
            <li className={styles.item}>
              <Entry role="helper" at={null}>
                <span className={styles.dots} aria-label="The helper is reading">
                  <span />
                  <span />
                  <span />
                </span>
              </Entry>
            </li>
          )}
        </ol>
      </div>

      {/* At an AI limit nothing is refused: the rules read what is typed. Said here, where
          the typing happens, so a plainer answer than usual isn't a surprise. */}
      {basic && usage && (
        <p className={styles.basic} role="status">
          {basic} The helper is in basic mode until {backAt(usage)}. <Link href="/settings#ai-usage">See usage</Link>
        </p>
      )}

      <form
        className={styles.compose}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor="helper-input" className="visually-hidden">
          Tell the helper what you studied, or ask anything
        </label>
        <textarea
          id="helper-input"
          rows={2}
          value={text}
          placeholder="What did you study? Or ask: what's next, can I skip…"
          maxLength={MESSAGE_MAX}
          aria-describedby={left <= 200 ? "helper-input-left" : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {left <= 200 && (
          <span id="helper-input-left" className={styles.left} aria-live="polite">
            {left} left
          </span>
        )}
        <button type="submit" className={ui.primary} disabled={!text.trim() || helper.thinking} aria-label="Send">
          <Icon name="enter" />
        </button>
      </form>
    </div>
  );
}

function Entry({ role, at, children }: { role: ChatMessage["role"]; at: string | null; children: React.ReactNode }) {
  return (
    <div className={styles.entry} data-role={role}>
      <p className={styles.who}>
        {role === "helper" ? (
          <>
            <Mark size={14} /> Trellis
          </>
        ) : (
          "You"
        )}
        {at && <span className="num">{new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>}
      </p>
      <div className={styles.body}>{children}</div>
    </div>
  );
}

/**
 * A message's cards. `latest`: this is the newest helper message. Choice buttons work only
 * there: an old one tapped hours later restarted a flow the conversation had moved past
 * (QA 29 Nov 2026). They stay visible, disabled, so the history still reads.
 */
function Cards({ cards, message, helper, onOpen, latest }: { cards?: Card[]; message: ChatMessage | null; helper: Helper; onOpen: (id: string) => void; latest: boolean }) {
  if (!cards?.length) return null;
  return (
    <div className={styles.cards}>
      {cards.map((c, i) => {
        if (c.type === "confirm" && message) return <ConfirmCard key={i} card={c} onSave={(p) => helper.save(message.id, i, p)} onCancel={() => helper.cancel(message.id, i)} onUndo={() => helper.undo(message.id, i)} />;
        if (c.type === "prompt") return <PromptCard key={i} topicId={c.topicId} onOpen={onOpen} />;
        if (c.type === "topics") return <TopicsCard key={i} topicIds={c.topicIds} onOpen={onOpen} />;
        if (c.type === "offmap") return <OffMapCard key={i} query={c.query} />;
        if (c.type === "choose")
          return (
            <div key={i} className={styles.choices}>
              {c.options.map((o) => (
                <button key={o.label} type="button" className={ui.btn} disabled={helper.thinking || !latest} onClick={() => helper.pick(o.outcome ?? c.outcome, o.topicIds, o.outcome ? `${o.label}: ${topicById.get(o.topicIds[0])?.name}` : o.label)}>
                  {o.label}
                </button>
              ))}
            </div>
          );
        // A "suggest" card saved by an older version: ignored. Chips now come only from
        // <Suggestions>, under the latest reply.
        return null;
      })}
    </div>
  );
}

/** What the student might say next. Only under the latest reply; older ones show none. */
function Suggestions({ helper }: { helper: Helper }) {
  if (!helper.suggestions.length) return null;
  return (
    <div className={styles.suggest} role="group" aria-label="Things you could say">
      {helper.suggestions.map((o) => (
        <button key={o} type="button" disabled={helper.thinking} onClick={() => helper.say(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ "How did State go?"

/**
 * When the student comes back after taking a prompt and hasn't said how it went, one line
 * asks (design.md §7, frontend.md §13). Got it / Partly / Stuck go through the helper like
 * the topic panel's buttons, so the one question and the confirm card still follow.
 * "Not yet" hides it for this visit and saves nothing. It never says how long ago: "you
 * took this 9 days ago" reads as a reproach.
 */
function HowDidItGo({ helper }: { helper: Helper }) {
  const { promptTakes, checkIns, subjectId } = useStore();
  const [hidden, setHidden] = useState<string | null>(null);
  // Re-read each render: a take becomes due 10 minutes after it was taken.
  const mine = promptTakes.filter((t) => topicById.get(t.topicId)?.subjectId === subjectId);
  const take = awaitingReport(mine, checkIns, new Date());
  if (!take || take.id === hidden) return null;
  const name = topicById.get(take.topicId)!.name;

  return (
    <div className={styles.followUp} role="region" aria-label="How did it go?">
      <p>How did {name} go?</p>
      {OUTCOMES.map((o) => (
        <button
          key={o.value}
          type="button"
          className={ui.btn}
          disabled={helper.thinking}
          onClick={() => helper.pick(o.value, [take.topicId], `${o.label}: ${name}`)}
        >
          {o.label}
        </button>
      ))}
      <button type="button" className={ui.ghost} onClick={() => setHidden(take.id)}>
        Not yet
      </button>
    </div>
  );
}

// ------------------------------------------------------------ "Here's what I'll save"

function ConfirmCard({
  card,
  onSave,
  onCancel,
  onUndo,
}: {
  card: Extract<Card, { type: "confirm" }>;
  onSave: (p: Proposal) => void;
  onCancel: () => void;
  onUndo: () => void;
}) {
  const [draft, setDraft] = useState<Proposal>(card.proposal);
  const open = card.state === "open";
  const p = open ? draft : card.proposal;
  const single = p.updates.length === 1 ? p.updates[0].topicId : null;

  const setOutcome = (i: number, outcome: Outcome) =>
    setDraft({ ...draft, updates: draft.updates.map((u, j) => (j === i ? { ...u, outcome } : u)) });
  const setExperience = (i: number, patch: Partial<Proposal["experiences"][number]>) =>
    setDraft({ ...draft, experiences: draft.experiences.map((e, j) => (j === i ? { ...e, ...patch } : e)) });

  return (
    <div className={styles.confirm} data-state={card.state}>
      <ul className={styles.changes}>
        {p.updates.map((u, i) => (
          <li key={u.topicId}>
            <span className={styles.changeTopic}>{topicById.get(u.topicId)?.name}</span>
            {open ? (
              <span className={ui.segmented} role="group" aria-label={`How ${topicById.get(u.topicId)?.name} went`}>
                {OUTCOMES.map((o) => (
                  <button key={o.value} type="button" className={ui.segment} aria-pressed={u.outcome === o.value} onClick={() => setOutcome(i, o.value)}>
                    <StatusMark status={o.status} size={8} />
                    {o.label}
                  </button>
                ))}
              </span>
            ) : (
              <span className={styles.changeOutcome}>
                <StatusMark status={OUTCOMES.find((o) => o.value === u.outcome)!.status} size={8} />
                {OUTCOMES.find((o) => o.value === u.outcome)!.label}
              </span>
            )}
          </li>
        ))}
        {p.experiences.map((e, i) => (
          <li key={i} className={styles.changeNote}>
            {open ? (
              <>
                <Dropdown
                  label="What kind of note"
                  size="sm"
                  value={e.kind}
                  options={KINDS}
                  onChange={(kind) => setExperience(i, { kind })}
                />
                <textarea rows={2} value={e.text} onChange={(ev) => setExperience(i, { text: ev.target.value, line: tidy(ev.target.value) })} aria-label="Your words" />
              </>
            ) : (
              <>
                <span className={styles.kind}>{KINDS.find((k) => k.value === e.kind)!.label}</span>
                <span>“{e.text}”</span>
              </>
            )}
          </li>
        ))}
        {open && single && p.experiences.length === 0 && (
          <li className={styles.changeNote}>
            <button
              type="button"
              className={ui.ghost}
              onClick={() => setDraft({ ...draft, experiences: [{ topicId: single, kind: "hard", text: "", line: "" }] })}
            >
              <Icon name="plus" size={14} />
              Add how it went
            </button>
          </li>
        )}
      </ul>

      <div className={styles.confirmBar}>
        {open && (
          <>
            <button type="button" className={ui.primary} onClick={() => onSave(draft)}>
              <Icon name="check" />
              Save
            </button>
            <button type="button" className={ui.ghost} onClick={onCancel}>
              Cancel
            </button>
            <span className={styles.hint}>Nothing is saved until you press Save.</span>
          </>
        )}
        {card.state === "saved" && (
          <span className={styles.status}>
            <Icon name="check" size={14} /> Saved
            <button type="button" onClick={onUndo}>
              Undo
            </button>
          </span>
        )}
        {card.state === "cancelled" && <span className={styles.status}>Not saved</span>}
        {card.state === "undone" && <span className={styles.status}>Undone. Nothing from this was kept.</span>}
      </div>
    </div>
  );
}

/**
 * The topics a reply is about ("what do I need for X?", "is X on my map?"): one row each,
 * with its status and minutes. A tap opens the topic on the map, where its path lights up.
 * Live in old messages too: opening a topic changes nothing, so it can't restart a flow
 * the way an old choice button could.
 */
function TopicsCard({ topicIds, onOpen }: { topicIds: string[]; onOpen: (id: string) => void }) {
  const { statuses } = useStore();
  const list = topicIds.map((id) => topicById.get(id)).filter((t) => t !== undefined);
  if (!list.length) return null;
  return (
    <ul className={styles.topicList}>
      {list.map((t) => {
        const s = statusOf(statuses, t.id);
        return (
          <li key={t.id}>
            <button type="button" onClick={() => onOpen(t.id)} aria-label={`Open ${t.name} on the map`}>
              <StatusMark status={s} />
              <span className={styles.topicName}>{t.name}</span>
              <span className={styles.topicMeta}>
                {STATUS_LABEL[s]} · {aboutMinutes(t.minutes).replace("about ", "")}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Something the map doesn't cover: a general prompt, labelled as not built from the map,
 * and "Ask for it to be added", saved as a subject request (the same table "Learning
 * something else?" on /start uses; design.md §7 says why no new table).
 *
 * Where this falls short: "Asked" is remembered only until the page reloads, so the button
 * comes back and a second tap saves a second request. Harmless (the owner reads them by
 * hand), and it saves a column on chat messages and a route to update one.
 */
function OffMapCard({ query }: { query: string }) {
  const { subjectId, act } = useStore();
  const [unfolded, setUnfolded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  const text = generalPrompt(subjectId, query, instructions);
  const subject = subjectById.get(subjectId)!;

  return (
    <div className={styles.promptCard} data-open={unfolded || undefined}>
      <div className={styles.promptRow}>
        <button type="button" className={styles.promptToggle} aria-expanded={unfolded} onClick={() => setUnfolded((u) => !u)}>
          <Icon name="chevron" size={14} className={styles.promptChevron} />
          <span>General prompt: {query}</span>
          <span className={styles.offMapTag}>Not on your map</span>
        </button>
        {!unfolded && (
          <span className={styles.promptActions}>
            <button
              type="button"
              className={ui.iconBtn}
              aria-label={copied ? "Copied" : `Copy the general prompt for ${query}`}
              onClick={() => {
                navigator.clipboard?.writeText(text).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
            >
              <Icon name={copied ? "check" : "copy"} size={15} />
            </button>
            <a className={styles.promptLink} href={chatGptUrl(text)} target="_blank" rel="noreferrer">
              ChatGPT
            </a>
            <a className={styles.promptLink} href={claudeUrl(text)} target="_blank" rel="noreferrer">
              Claude
            </a>
          </span>
        )}
      </div>
      {unfolded && <pre className={styles.generalPrompt}>{text}</pre>}
      <button
        type="button"
        className={styles.promptOpen}
        disabled={asked}
        onClick={() => {
          // 120: the subject_requests column. The subject goes first so the owner can tell
          // a missing topic from a missing subject.
          void act.requestSubject(`${subject.name} topic: ${query}`.slice(0, 120));
          setAsked(true);
        }}
      >
        {asked ? "Asked. Thanks: it's noted for when the map is updated." : "Ask for it to be added"}
      </button>
    </div>
  );
}

/** A prompt, folded to one line: copy or open it straight away, or unfold to read it. */
function PromptCard({ topicId, onOpen }: { topicId: string; onOpen: (id: string) => void }) {
  const { statuses, checkIns, experiences, act } = useStore();
  const [unfolded, setUnfolded] = useState(false);
  const [copied, setCopied] = useState(false);
  const topic = topicById.get(topicId);
  if (!topic) return null;
  const prompt = buildPrompt(topic, statuses, checkIns, experiences, instructions);
  // Taking the prompt is recorded (so the helper can ask how it went); looking at it isn't.
  const took = (via: "copy" | "chatgpt" | "claude") => void act.tookPrompt(topicId, via);

  return (
    <div className={styles.promptCard} data-open={unfolded || undefined}>
      <div className={styles.promptRow}>
        <button type="button" className={styles.promptToggle} aria-expanded={unfolded} onClick={() => setUnfolded((u) => !u)}>
          <Icon name="chevron" size={14} className={styles.promptChevron} />
          <StatusMark status={statusOf(statuses, topicId)} />
          <span>Prompt for {topic.name}</span>
        </button>
        {!unfolded && (
          <span className={styles.promptActions}>
            <button
              type="button"
              className={ui.iconBtn}
              aria-label={copied ? "Copied" : `Copy the prompt for ${topic.name}`}
              onClick={() => {
                navigator.clipboard?.writeText(prompt.text).catch(() => {});
                took("copy");
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
            >
              <Icon name={copied ? "check" : "copy"} size={15} />
            </button>
            <a className={styles.promptLink} href={chatGptUrl(prompt.text)} target="_blank" rel="noreferrer" onClick={() => took("chatgpt")}>
              ChatGPT
            </a>
            <a className={styles.promptLink} href={claudeUrl(prompt.text)} target="_blank" rel="noreferrer" onClick={() => took("claude")}>
              Claude
            </a>
          </span>
        )}
      </div>
      {unfolded && (
        <>
          <PromptView prompt={prompt} topicId={topicId} compact />
          <button type="button" className={styles.promptOpen} onClick={() => onOpen(topicId)}>
            Open {topic.name}
            <Icon name="forward" size={14} />
          </button>
        </>
      )}
    </div>
  );
}
