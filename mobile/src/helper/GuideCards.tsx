// The two cards the helper's questions about the map add (design.md §7, the web's TopicsCard
// and OffMapCard in Chat.tsx): a short list of topics, and something the map doesn't cover.
// They take everything as props, like RouteList, so a test can draw them without the store;
// Thread.tsx wires them to the store and the router.

import { topicById } from "@shared/data";
import { instructions } from "@shared/data/instructions";
import { STATUS_LABEL, statusOf } from "@shared/graph";
import { aboutMinutes } from "@shared/helper";
import { chatGptUrl, claudeUrl, generalPrompt } from "@shared/prompt";
import type { Status, SubjectId } from "@shared/types";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { useTheme } from "@/theme/theme";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { StatusMark } from "@/ui/Status";
import { T } from "@/ui/Text";

/**
 * One row per topic, with its status and minutes. A tap opens the topic's screen. Live in
 * old messages too: opening a topic changes nothing, so it can't restart a flow.
 */
export function TopicsList({ topicIds, statuses, onOpen }: { topicIds: string[]; statuses: Map<string, Status>; onOpen: (id: string) => void }) {
  const { c } = useTheme();
  const list = topicIds.map((id) => topicById.get(id)).filter((t) => t !== undefined);
  if (!list.length) return null;
  return (
    <View style={[styles.box, { borderColor: c.border }]}>
      {list.map((t) => {
        const s = statusOf(statuses, t.id);
        return (
          <Pressable
            key={t.id}
            accessibilityRole="button"
            accessibilityLabel={`Open ${t.name}`}
            onPress={() => onOpen(t.id)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.raised }]}
          >
            <StatusMark status={s} />
            <T weight={500} numberOfLines={1} style={{ flex: 1 }}>
              {t.name}
            </T>
            <T size="small" tone="muted">
              {STATUS_LABEL[s]} · {aboutMinutes(t.minutes).replace("about ", "")}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Something the map doesn't cover: a general prompt, labelled as not built from the map,
 * and "Ask for it to be added" (`onAsk` saves a subject request). "Asked" lasts until the
 * screen is left, as on the web.
 */
export function OffMap({ query, subjectId, onAsk }: { query: string; subjectId: SubjectId; onAsk: () => void }) {
  const { c } = useTheme();
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  const text = generalPrompt(subjectId, query, instructions);
  return (
    <View style={[styles.box, styles.offMap, { borderColor: c.border }]}>
      <View style={styles.head}>
        <Icon name="external" tone="faint" size={14} />
        <T weight={500} style={{ flex: 1 }}>
          General prompt
        </T>
        <T size="small" tone="muted">
          Not on your map
        </T>
      </View>
      <View style={styles.chips}>
        <Button
          size="small"
          kind="primary"
          icon={copied ? "check" : "copy"}
          label={copied ? "Copied" : "Copy"}
          onPress={async () => {
            await Clipboard.setStringAsync(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }}
        />
        <Button size="small" label="ChatGPT" trailing="external" onPress={() => void Linking.openURL(chatGptUrl(text))} />
        <Button size="small" label="Claude" trailing="external" onPress={() => void Linking.openURL(claudeUrl(text))} />
      </View>
      <Button
        size="small"
        kind="ghost"
        label={asked ? "Asked. Thanks." : "Ask for it to be added"}
        disabled={asked}
        onPress={() => {
          onAsk();
          setAsked(true);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingHorizontal: 8, borderRadius: 8 },
  offMap: { padding: 12, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
