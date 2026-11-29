"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { StatusMark } from "@/components/ui/Status";
import ui from "@/components/ui/ui.module.css";
import { kids, shortcutsOf, subjectById, topicById } from "@shared/data";
import { gsap, prefersReducedMotion, useGSAP } from "@/lib/gsap";
import { needsOf, summarise, unsortedAreas } from "@shared/graph";
import { useStore } from "@/lib/store";
import type { ClaimKind } from "@shared/types";
import styles from "../start.module.css";

const CHOICES: { kind: ClaimKind; label: string; key: string }[] = [
  { kind: "know", label: "I know it", key: "1" },
  { kind: "shaky", label: "Shaky", key: "2" },
  { kind: "new", label: "New to me", key: "3" },
];

// /start/sort deals one card per big topic on the goal's route. /start/sort?only=unsorted
// (linked from the map after a goal change) deals only the ones never sorted, so changing
// goal doesn't mean sorting everything again.
//
// `only` is read in the BROWSER (useSearchParams): CloudFront sends only `_rsc` on to the
// server (docs/aws.md §4), so the server's searchParams never had it and every "Sort them"
// dealt the whole deck again (QA 29 Nov 2026). Suspense is what Next needs around
// useSearchParams on a page it renders ahead of time.
export default function SortPage() {
  return (
    <Suspense fallback={<div aria-busy="true" aria-label="Loading" />}>
      <Sort />
    </Suspense>
  );
}

function Sort() {
  const router = useRouter();
  const onlyUnsorted = useSearchParams().get("only") === "unsorted";
  const { goal, statuses, claims, mode, dispatch, act } = useStore();
  // One-tap answers ("I already know React"), offered before the first card. Not on the
  // "only unsorted" pass: a student who changed goal has already answered them once.
  const shortcuts = goal && !onlyUnsorted ? shortcutsOf(goal.subjectId) : [];
  const [chosen, setChosen] = useState<string[]>([]);
  const chosenKey = chosen.join(",");
  const subjectId = goal?.subjectId;
  // Topics the chosen shortcuts mark known; their big topics leave the deck.
  const known = useMemo(
    () => new Set(shortcuts.filter((s) => chosen.includes(s.id)).flatMap((s) => s.topics)),
    // Keyed on the choice and the subject, not on the arrays (new every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chosenKey, subjectId],
  );
  const deck = useMemo(() => {
    if (!goal) return [];
    if (onlyUnsorted) return unsortedAreas(goal, claims);
    // One card per big topic on the route. Its subtopics inherit the answer.
    return summarise(goal, statuses).areas.filter((t) => !known.has(t.id));
    // The deck is dealt once per goal (and again only when a shortcut is toggled, which can
    // happen before the first answer only): answering cards must not reshuffle it. Also
    // once the record has loaded (`mode`): while loading, the store holds the sample
    // student, who has sorted everything, so "only unsorted" dealt nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal?.id, onlyUnsorted, known, mode]);
  const [answers, setAnswers] = useState<ClaimKind[]>([]);
  const card = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const index = answers.length;
  const topic = deck[index];
  const done = deck.length > 0 && index >= deck.length;

  const choose = useCallback((kind: ClaimKind) => {
    if (!topic || busy.current) return;
    if (prefersReducedMotion() || !card.current) {
      setAnswers((a) => [...a, kind]);
      return;
    }
    busy.current = true;
    const dir = kind === "know" ? -1 : kind === "new" ? 1 : 0;
    gsap.to(card.current, {
      x: dir * 140,
      y: dir === 0 ? -60 : -12,
      rotation: dir * 6,
      opacity: 0,
      duration: 0.28,
      ease: "power2.in",
      onComplete: () => {
        setAnswers((a) => [...a, kind]);
        busy.current = false;
      },
    });
  }, [topic, setAnswers]);

  // Each new card settles in from below.
  useGSAP(
    () => {
      if (!card.current) return;
      if (prefersReducedMotion()) return;
      gsap.fromTo(card.current, { y: 28, opacity: 0, x: 0, rotation: 0 }, { y: 0, opacity: 1, duration: 0.38, ease: "power3.out" });
    },
    { scope: stage, dependencies: [index] },
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const c = CHOICES.find((x) => x.key === e.key);
      if (c) choose(c.kind);
      if (e.key === "Backspace") setAnswers((a) => a.slice(0, -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choose]);

  // The deck is dealt once, so deal it from the real record: while the store is still
  // finding out who this is, claims are empty and every area would look unsorted.
  if (mode === "loading") return <div aria-busy="true" aria-label="Loading" />;

  if (!goal) {
    return (
      <div className={styles.sortWrap}>
        <h1 className={styles.h1}>Pick a goal first</h1>
        <Link href="/start" className={ui.primary}>
          Choose a subject and goal
        </Link>
      </div>
    );
  }

  const count = (k: ClaimKind) => answers.filter((a) => a === k).length;

  const finish = async () => {
    await act.addClaims([
      // What a shortcut marks comes first, so the cards' own answers (sent after) win where
      // both name the same topic.
      ...[...known].map((topicId) => ({ topicId, claim: "know" as const })),
      ...deck.map((t, i) => ({ topicId: t.id, claim: answers[i] })),
    ]);
    dispatch({ type: "select", topicId: null });
    router.push("/map");
  };

  return (
    <div ref={stage} className={styles.sortWrap}>
      <div className={styles.sortHead}>
        <h1 className={styles.h1}>{done ? "Your map is ready" : "How well do you know these big topics?"}</h1>
        <p className={styles.lede}>
          {done
            ? "Trellis believes you, loosely. It starts small: each big topic opens into its smaller topics when you reach it."
            : `${goal.name}. Go with your first instinct; nothing here is a test.`}
        </p>
        <div className={styles.progress} aria-label={`${Math.min(index, deck.length)} of ${deck.length} sorted`}>
          <span className={styles.progressTrack}>
            <span style={{ width: `${(Math.min(index, deck.length) / deck.length) * 100}%` }} />
          </span>
          <span className="num">
            {Math.min(index, deck.length)} of {deck.length}
          </span>
        </div>
      </div>

      {!done && index === 0 && shortcuts.length > 0 && (
        <div className={styles.shortcuts}>
          {shortcuts.map((s) => {
            const on = chosen.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                className={styles.shortcut}
                aria-pressed={on}
                onClick={() => setChosen((c) => (on ? c.filter((x) => x !== s.id) : [...c, s.id]))}
              >
                <StatusMark status={on ? "know" : "new"} size={12} />
                <span>
                  <span className={styles.shortcutLabel}>{s.label}</span>
                  <span className={styles.shortcutNote}>{s.note}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!done && topic && (
        <>
          <div ref={card} className={styles.card} key={topic.id}>
            <p className={styles.cardSubject}>
              {subjectById.get(topic.subjectId)!.shortName} · <span className="num">{kids(topic.id).length}</span> topics inside
            </p>
            <h2 className={styles.cardTitle}>{topic.name}</h2>
            <p className={styles.cardSummary}>{topic.summary}</p>
            <p className={styles.cardNeeds}>
              {needsOf(topic.id).length
                ? `Builds on ${needsOf(topic.id)
                    .map((id) => topicById.get(id)!.name)
                    .join(", ")}`
                : "Where the subject starts: nothing comes before it."}
            </p>
          </div>

          <div className={styles.choices}>
            {CHOICES.map((c) => (
              <button key={c.kind} type="button" className={styles.choice} onClick={() => choose(c.kind)}>
                <StatusMark status={c.kind === "new" ? "new" : c.kind} size={12} />
                {c.label}
                <span className={ui.kbd}>{c.key}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`${ui.ghost} ${styles.undo}`}
            disabled={index === 0}
            onClick={() => setAnswers((a) => a.slice(0, -1))}
          >
            <Icon name="back" />
            Previous topic
          </button>
        </>
      )}

      {done && (
        <div className={styles.result}>
          <dl className={styles.resultFigs}>
            <div>
              <dt>
                <StatusMark status="know" /> You know
              </dt>
              <dd className="num">{count("know")}</dd>
            </div>
            <div>
              <dt>
                <StatusMark status="shaky" /> Shaky
              </dt>
              <dd className="num">{count("shaky")}</dd>
            </div>
            <div>
              <dt>
                <StatusMark status="new" /> New to you
              </dt>
              <dd className="num">{count("new")}</dd>
            </div>
          </dl>
          <div className={styles.footer}>
            <button type="button" className={ui.primary} onClick={finish}>
              Open my map
              <Icon name="forward" />
            </button>
            <button type="button" className={ui.ghost} onClick={() => setAnswers((a) => a.slice(0, -1))}>
              Change the last one
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
