// The evaluation set for the helper's questions about the map (team-tasks/helper-guidance.md
// §4 "Tests"): real and realistic phrasings, each with the kind of message it is and,
// where it matters, a phrase the final answer must contain.
//
// Two readers use it:
//   - test/helper-guidance.test.ts runs every case not marked `modelOnly` through the rules,
//     on every `npm test`;
//   - tools/eval-reader.ts sends every case to the configured model on Bedrock once, to measure the model
//     (npm run ai:eval; about 80 calls, about $0.25).
// Some phrasings are marked `modelOnly`: free wording the rules were never meant to read,
// which is exactly why the model is there.

import type { SubjectId } from "@shared/types";

export interface EvalCase {
  text: string;
  subject: SubjectId;
  /** The Reading path it should be read as. */
  path: string;
  /** Text the reply must contain: a topic's name, or "isn't on your" for an off-map thing. */
  says?: string;
  /** Free wording only the model is expected to read. */
  modelOnly?: boolean;
}

const c = (text: string, subject: SubjectId, path: string, says?: string, modelOnly?: boolean): EvalCase => ({ text, subject, path, says, modelOnly });

export const EVAL_CASES: EvalCase[] = [
  // ---- A. what do I need for X (the teacher's first question, as typed)
  c("which topics needs to be done if i want to practice concurrency in mongodb?", "mongodb", "needs", "How MongoDB stores data"),
  c("what do i need before multi-document transactions?", "mongodb", "needs", "Multi-document transactions"),
  c("what topics do i need for aggregation", "mongodb", "needs", "Aggregation"),
  c("wat do i need b4 sharding?", "mongodb", "needs", "Sharding"),
  c("prereqs for $lookup?", "mongodb", "needs", "$lookup"),
  c("am I ready for $lookup?", "mongodb", "needs", "$lookup"),
  c("how far am i from sharding", "mongodb", "needs", "Sharding"),
  c("am i ready for consumer groups", "redis", "needs", "Consumer groups"),
  c("flatlist se pehle kya chahiye? what do i need before flatlist", "react-native", "needs", "FlatList"),
  c("which topics need to be done before navigation?", "react-native", "needs"),
  c("do i need when you need a transaction for multi-document transactions?", "mongodb", "needs", "Yes"),
  c("should i learn multi-document transactions or when you need a transaction first?", "mongodb", "needs", "When you need a transaction first"),
  c("I want to get to change streams, what's in the way?", "mongodb", "needs", "Change streams", true),
  c("what should i finish before i can start on flatlist", "react-native", "needs", "FlatList", true),
  c("kya kya karna padega replication se pehle", "redis", "needs", "Replication", true),
  c("is State required before FlatList?", "react-native", "needs", undefined, true),

  // ---- after
  c("what comes after state?", "react-native", "after", "State"),
  c("what does replication unlock", "redis", "after", "Replication"),
  c("what does indexes unlock?", "mongodb", "after", "Indexes"),
  c("once I'm done with props, what opens up?", "react-native", "after", "Props", true),

  // ---- B. does my map have X (the teacher's second question)
  c("does my map cover GridFS?", "mongodb", "coverage", "Storing files"),
  c("does my map teach change streams?", "mongodb", "coverage", "Change streams"),
  c("is gridfs on my map?", "mongodb", "coverage", "Storing files"),
  c("where is change streams on my map?", "mongodb", "coverage", "Change streams"),
  c("is GridFS covered?", "mongodb", "coverage", "Storing files"),
  c("how hard is aggregation?", "mongodb", "coverage", "Aggregation"),
  c("how long is flatlist?", "react-native", "coverage", "FlatList"),
  c("does the map have hash slots?", "redis", "coverage"),
  c("where is expo router on my map", "react-native", "coverage"),
  c("is redux in my map", "react-native", "coverage", "Redux Toolkit"),
  c("is change streams part of my goal?", "mongodb", "coverage", "Change streams"),
  c("what's in the aggregation section?", "mongodb", "coverage", "Aggregation"),
  c("does trellis have anything on vector search", "mongodb", "coverage", "Vector Search", true),
  c("will I learn about streams here?", "redis", "coverage", undefined, true),

  // ---- C. things the map doesn't cover (the teacher's third question)
  c("is Atlas Device Sync in my map?", "mongodb", "coverage", "isn't on your"),
  c("does my map cover MongoDB Charts?", "mongodb", "coverage", "isn't on your"),
  c("does trellis teach kubernetes?", "mongodb", "coverage", "isn't on your"),
  c("is GraphQL on the map?", "react-native", "coverage", "isn't on your"),
  c("is consumer groups on my map?", "mongodb", "coverage", "Redis"),
  c("explain graphql", "mongodb", "explain", "isn't on your"),
  c("do you guys cover Realm at all?", "mongodb", "coverage", "isn't on your", true),

  // ---- D. where am I
  c("how much is left?", "mongodb", "progress"),
  c("how much is left", "redis", "progress"),
  c("how far along am I?", "mongodb", "progress"),
  c("how many topics have i done?", "react-native", "progress"),
  c("how long will my goal take?", "mongodb", "progress"),
  c("what have I done this week?", "mongodb", "progress"),
  c("what did i study this week", "mongodb", "progress"),
  c("what am I stuck on?", "mongodb", "progress"),
  c("what's shaky?", "redis", "progress"),
  c("what's my weakest area?", "mongodb", "progress"),
  c("give me a quick status of where i stand", "react-native", "progress", undefined, true),
  c("kitna bacha hai abhi?", "redis", "progress", undefined, true),

  // ---- E. what should I do
  c("I have 2 hours, what should I do?", "mongodb", "plan", "Documents and collections"),
  c("i got 30 mins, what should i study", "redis", "plan"),
  c("have an hour today, plan?", "react-native", "plan"),
  c("what can I skip for my goal?", "mongodb", "plan", "You can skip"),
  c("what else can i skip", "mongodb", "plan", "You can skip"),
  c("which goal is right for me?", "mongodb", "plan", "All of MongoDB"),
  c("what's the difference between the goals?", "redis", "plan"),
  c("I'm overwhelmed, it's too much", "mongodb", "plan", "Just one thing"),
  c("too much stuff, i'm overwhelmed", "react-native", "plan", "Just one thing"),
  c("only 45 minutes before class, what can I get done?", "mongodb", "plan", undefined, true),

  // ---- the old paths must stay where they were
  c("what's next?", "mongodb", "next"),
  c("can I skip replica sets?", "mongodb", "skip"),
  c("why am i stuck?", "redis", "why_stuck"),
  c("explain flatlist", "react-native", "explain", "FlatList"),
  c("what is gridfs?", "mongodb", "explain", "Storing files"),
  c("finished flatlist, keys were easy", "react-native", "report"),
  c("I'm stuck on consumer groups", "redis", "report"),
  c("is there a dark mode?", "mongodb", "app_help"),
  c("I learned GraphQL and wired up Apollo, I'd call it done", "mongodb", "report", "couldn't find"),
];
